import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { AUTH_FAILURE_INSERT_SQL, AUTH_RATE_CHECK_SQL } from '../../src/auth/rate-limit'
import { SESSION_RESOLVE_SQL, SESSION_TOUCH_SQL } from '../../src/auth/sessions'
import { KV_RESERVE_SQL } from '../../src/lib/kv-budget'
import {
  CLEANUP_CORE_AUDIT_SQL,
  CLEANUP_CORE_COUNTERS_SQL,
  CLEANUP_CORE_FAILURES_SQL,
  CLEANUP_CORE_SQL,
} from '../../src/scheduler/core-cleanup'
import { HEARTBEAT_FINISH_SQL, HEARTBEAT_START_SQL } from '../../src/scheduler/heartbeat'
import { TICK_LEASE_ACQUIRE_SQL, TICK_LEASE_RELEASE_SQL } from '../../src/scheduler/leases'
import { resetDb } from '../support/db'
import statementsSql from './statements.sql?raw'

type Value = string | number | null
type Row = Value[]

const NOW = 1_761_380_000_000
const DAY = '2026-10-25'
const DAY_MS = 86_400_000

const EXPECTED_TABLES = [
  'app_config',
  'applications',
  'attachments',
  'audit_log',
  'auth_failures',
  'campaign_attachments',
  'campaign_recipients',
  'campaigns',
  'daily_counters',
  'directory_syncs',
  'hunt_candidates',
  'hunt_events',
  'hunt_runs',
  'identities',
  'inbound_attachments',
  'inbound_messages',
  'message_attachments',
  'messages',
  'outreach_profile',
  'scheduler_leases',
  'scheduler_state',
  'sessions',
  'suppressions',
  'templates',
  'users',
  'webhook_events',
  'yc_batches',
  'yc_companies',
]

function parseStatements(text: string): Record<string, string> {
  const statements: Record<string, string> = {}
  for (const chunk of text.split(/^-- stmt: /m)) {
    const trimmed = chunk.trim()
    if (trimmed === '') continue
    const newline = trimmed.indexOf('\n')
    const name = trimmed.slice(0, newline).trim()
    statements[name] = trimmed
      .slice(newline + 1)
      .trim()
      .replace(/;$/, '')
  }
  return statements
}

const STMTS = parseStatements(statementsSql)

function normalize(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().replace(/;$/, '')
}

async function q(name: string, params: Value[] = []): Promise<{ rows: Row[]; changes: number }> {
  const sql = STMTS[name]
  if (sql === undefined) throw new Error(`unknown statement ${name}`)
  const result = await env.DB.prepare(sql)
    .bind(...params)
    .run()
  const rows = (result.results as Record<string, Value>[]).map((row) => Object.values(row))
  return { rows, changes: result.meta.changes ?? 0 }
}

async function run(sql: string, params: Value[] = []): Promise<Row[]> {
  return env.DB.prepare(sql)
    .bind(...params)
    .raw<Row>()
}

async function expectFail(sql: string, params: Value[] = []): Promise<void> {
  await expect(
    env.DB.prepare(sql)
      .bind(...params)
      .run(),
  ).rejects.toThrow(/constraint failed/i)
}

async function today(): Promise<string> {
  return String((await run("SELECT date('now')"))[0][0])
}

async function draft(id: string, to: string[] = ['a@b.co'], kind = 'compose') {
  await run(
    "INSERT INTO messages (id, kind, status, from_address, to_json, subject, body_text, created_at, updated_at) VALUES (?1, ?2, 'draft', 'sales@weaveward.com', ?3, 'Hi', 'Body', ?4, ?4)",
    [id, kind, JSON.stringify(to), NOW],
  )
}

async function queued(id: string, when: number, priority = 50, capDay: string | null = null) {
  await run(
    "INSERT INTO messages (id, kind, status, priority, from_address, to_json, next_attempt_at, quota_cost, cap_day, created_at, updated_at) VALUES (?1, 'compose', 'queued', ?2, 'sales@weaveward.com', '[\"q@x.co\"]', ?3, ?4, ?5, ?6, ?6)",
    [id, priority, when, capDay === null ? 0 : 1, capDay, NOW],
  )
}

describe('runtime SQL equals the validated statements', () => {
  it.each([
    ['kv_reserve', KV_RESERVE_SQL],
    ['session_resolve', SESSION_RESOLVE_SQL],
    ['session_touch', SESSION_TOUCH_SQL],
    ['auth_rate_check', AUTH_RATE_CHECK_SQL],
    ['auth_failure_insert', AUTH_FAILURE_INSERT_SQL],
    ['tick_lease_acquire', TICK_LEASE_ACQUIRE_SQL],
    ['tick_lease_release', TICK_LEASE_RELEASE_SQL],
    ['heartbeat_start', HEARTBEAT_START_SQL],
    ['heartbeat_finish', HEARTBEAT_FINISH_SQL],
    ['cleanup_core', CLEANUP_CORE_SQL],
    ['cleanup_core_failures', CLEANUP_CORE_FAILURES_SQL],
    ['cleanup_core_audit', CLEANUP_CORE_AUDIT_SQL],
    ['cleanup_core_counters', CLEANUP_CORE_COUNTERS_SQL],
  ])('%s', (name, sql) => {
    expect(normalize(sql)).toBe(normalize(STMTS[name]))
  })

  it('loads every named statement', () => {
    expect(Object.keys(STMTS)).toHaveLength(99)
  })
})

describe('schema and statements in workerd (port of validate_final.py)', () => {
  beforeAll(async () => {
    await resetDb(env.DB)
  })

  it('applies the three migrations and creates the 28 tables', async () => {
    const migrations = await run('SELECT name FROM d1_migrations ORDER BY id')
    expect(migrations.map((row) => row[0])).toEqual([
      '0001_core.sql',
      '0002_leads.sql',
      '0003_mail.sql',
    ])
    const tables = await run(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'd1_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    expect(tables.map((row) => row[0])).toEqual(EXPECTED_TABLES)
  })

  it('users, sessions, rate limits, the tick lease and the KV budget', async () => {
    await run(
      "INSERT INTO users (id, email, name, password_hash, password_changed_at, created_at, updated_at) VALUES ('usr_1', 'riandradiva@weaveward.com', 'Riandra', 'pbkdf2_sha256$100000$s$h', ?1, ?1, ?1)",
      [NOW],
    )
    await run(
      "INSERT INTO users (id, email, name, password_hash, password_changed_at, created_at, updated_at) VALUES ('usr_2', 'aliffirdaus@weaveward.com', NULL, 'pbkdf2_sha256$100000$s$h', ?1, ?1, ?1)",
      [NOW],
    )
    await expectFail(
      "INSERT INTO users (id, email, password_hash, password_changed_at, created_at, updated_at) VALUES ('usr_3', 'Upper@weaveward.com', 'pbkdf2_sha256$1$a$b', 1, 1, 1)",
    )
    await expectFail(
      "INSERT INTO users (id, email, password_hash, password_changed_at, created_at, updated_at) VALUES ('usr_3', 'x@weaveward.com', 'plain', 1, 1, 1)",
    )

    const sid = 'a'.repeat(64)
    await run(
      "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, absolute_expires_at) VALUES (?1, 'usr_1', ?2, ?2, ?3, ?4)",
      [sid, NOW, NOW + 7 * DAY_MS, NOW + 30 * DAY_MS],
    )
    expect((await q('session_resolve', [sid])).rows[0][5]).toBe('riandradiva@weaveward.com')
    await q('session_touch', [sid, NOW + 3_600_000, 7 * DAY_MS])
    expect((await run('SELECT expires_at FROM sessions WHERE id = ?1', [sid]))[0][0]).toBe(
      NOW + 3_600_000 + 7 * DAY_MS,
    )
    await q('session_touch', [sid, NOW + 29 * DAY_MS, 7 * DAY_MS])
    expect((await run('SELECT expires_at FROM sessions WHERE id = ?1', [sid]))[0][0]).toBe(
      NOW + 30 * DAY_MS,
    )
    await expectFail(
      "INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, absolute_expires_at) VALUES ('short', 'usr_1', 1, 1, 2, 3)",
    )

    for (let i = 0; i < 5; i++) {
      await q('auth_failure_insert', [
        'login',
        'riandradiva@weaveward.com',
        '203.0.113.7',
        NOW - i * 1000,
      ])
    }
    const rate = await q('auth_rate_check', [
      'login',
      'riandradiva@weaveward.com',
      '203.0.113.7',
      NOW - 15 * 60_000,
    ])
    expect(rate.rows[0]).toEqual([5, 5, NOW - 4000])

    expect((await q('tick_lease_acquire', ['tick-1', NOW, NOW + 55_000])).rows).toEqual([
      ['tick-1'],
    ])
    expect((await q('tick_lease_acquire', ['tick-2', NOW + 1000, NOW + 56_000])).rows).toEqual([])
    await q('tick_lease_release', ['tick-1'])
    expect((await q('tick_lease_acquire', ['tick-3', NOW + 2000, NOW + 57_000])).rows).toEqual([
      ['tick-3'],
    ])

    let granted = 0
    for (let i = 0; i < 5; i++) {
      if ((await q('kv_reserve', [DAY, 'kv_writes', 3])).rows.length > 0) granted += 1
    }
    expect(granted).toBe(3)
  })

  it('reservations, the cap, the kill switch and outreach creation', async () => {
    await run(
      "INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at) VALUES ('att_resume', 'att/att_resume', 'resume', 'base64', 'resume.pdf', 'application/pdf', 4, ?1)",
      [NOW],
    )
    await expectFail(
      "INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at) VALUES ('att_bad', 'att/att_bad', 'inbound', 'base64', 'x', 'text/plain', 1, 1)",
    )
    await run(
      "UPDATE outreach_profile SET resume_attachment_id = 'att_resume', sender_address = 'riandradiva@weaveward.com' WHERE id = 1",
    )

    await run('UPDATE app_config SET daily_send_cap = 3 WHERE id = 1')
    await draft('msg_a', ['a@b.co', 'c@d.co'])
    expect((await q('claim_inline', ['msg_a', 1, 'L1', NOW + 300_000, NOW])).rows).toEqual([
      ['msg_a', 2],
    ])
    expect((await q('reserve_quota', ['msg_a', 'L1', DAY, NOW, 50])).changes).toBe(1)
    await q('mark_attempt', ['msg_a', 'L1', NOW])
    expect((await q('load_claimed', ['msg_a', 'L1'])).rows).toHaveLength(1)
    expect((await q('reserve_quota', ['msg_a', 'L1', DAY, NOW, 50])).changes).toBe(0)
    await q('finalize_sent', ['msg_a', 'L1', 're_1', NOW + 1])
    expect(
      await run("SELECT status, cap_day, quota_cost, version FROM messages WHERE id = 'msg_a'"),
    ).toEqual([['sent', DAY, 2, 3]])

    await draft('msg_b', ['x@y.co', 'z@y.co'])
    await q('claim_inline', ['msg_b', 1, 'L2', NOW + 300_000, NOW])
    expect((await q('reserve_quota', ['msg_b', 'L2', DAY, NOW, 50])).changes).toBe(0)
    await q('revert_inline_claim', ['msg_b', 'L2', 'draft', NOW])
    expect(
      await run(
        "SELECT status, attempts, lease_token, next_attempt_at FROM messages WHERE id = 'msg_b'",
      ),
    ).toEqual([['draft', 0, null, null]])

    await run('UPDATE app_config SET daily_send_cap = 0 WHERE id = 1')
    await draft('msg_k')
    await q('claim_inline', ['msg_k', 1, 'LK', NOW + 300_000, NOW])
    expect((await q('reserve_quota', ['msg_k', 'LK', DAY, NOW, 50])).changes).toBe(0)
    await q('revert_inline_claim', ['msg_k', 'LK', 'draft', NOW])
    await run('UPDATE app_config SET daily_send_cap = 10 WHERE id = 1')

    const args: Value[] = [
      'msg_o1',
      'outreach',
      60,
      'riandradiva@weaveward.com',
      'Riandra',
      'riandradiva@weaveward.com',
      JSON.stringify(['jane@acme.ai']),
      'Subject',
      'Body',
      'acme-ai',
      null,
      JSON.stringify({ company_name: 'Acme AI', website: 'https://acme.ai' }),
      NOW,
      'LO1',
      NOW + 300_000,
      DAY,
      'usr_1',
      50,
    ]
    await run('UPDATE outreach_profile SET daily_limit = 1 WHERE id = 1')
    expect((await q('outreach_create_claimed', args)).changes).toBe(1)
    await q('outreach_attach_resume', ['msg_o1', 'att_resume'])
    expect((await q('outreach_created_status', ['msg_o1'])).rows).toEqual([['sending']])
    expect((await q('outreach_create_claimed', ['msg_o2', ...args.slice(1)])).changes).toBe(0)
    await q('outreach_attach_resume', ['msg_o2', 'att_resume'])
    expect((await q('outreach_created_status', ['msg_o2'])).rows).toEqual([])
    const huntArgs = ['msg_o3', 'hunt', 40, ...args.slice(3, 9), 'beta-labs', ...args.slice(10)]
    expect((await q('outreach_create_claimed', huntArgs)).changes).toBe(0)

    await q('finalize_sent', ['msg_o1', 'LO1', 're_o1', NOW + 5])
    await q('hook_outreach_applied', [
      'msg_o1',
      'acme-ai',
      'Acme AI',
      'https://acme.ai',
      'jane@acme.ai',
      NOW + 4,
    ])
    expect((await run('SELECT COUNT(*) FROM applications'))[0][0]).toBe(0)
    await q('hook_outreach_applied', [
      'msg_o1',
      'acme-ai',
      'Acme AI',
      'https://acme.ai',
      'jane@acme.ai',
      NOW + 5,
    ])
    expect(
      await run("SELECT status, contact_email FROM applications WHERE yc_slug = 'acme-ai'"),
    ).toEqual([['APPLIED', 'jane@acme.ai']])
    expect((await q('applications_count_applied_today', [await today()])).rows[0][0]).toBe(1)
  })

  it('dispatch claims, requeue, failure and the sweeper', async () => {
    await run(
      "INSERT INTO campaigns (id, name, status, from_address, created_at, updated_at) VALUES ('cmp_1', 'Blast', 'draft', 'sales@weaveward.com', ?1, ?1)",
      [NOW],
    )
    await queued('msg_q1', NOW - 10)
    await queued('msg_q2', NOW - 5, 60)
    await queued('msg_q3', NOW + 60_000)
    await queued('msg_q4', NOW - 1, 50, DAY)
    const first = await q('claim_due', ['T1', NOW + 300_000, NOW, 10, 1])
    const second = await q('claim_due', ['T2', NOW + 300_000, NOW, 10, 1])
    expect(first.rows.map((row) => row[0]).sort()).toEqual(['msg_q1', 'msg_q2', 'msg_q4'])
    expect(second.rows).toEqual([])

    await q('finalize_requeue', [
      'msg_q1',
      'T1',
      NOW + 60_000,
      1,
      1,
      1,
      'rate_limited',
      'rate_limit_exceeded',
      '429',
      NOW,
    ])
    expect(
      await run(
        "SELECT status, attempts, idem_generation, cap_day FROM messages WHERE id = 'msg_q1'",
      ),
    ).toEqual([['queued', 0, 2, null]])
    await queued('msg_q5', NOW - 1)
    expect((await q('claim_due', ['T3', NOW + 300_000, NOW + 61_000, 10, 0])).rows).toEqual([])
    await run(
      "UPDATE messages SET status = 'queued', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = ?1 WHERE id = 'msg_q4'",
      [NOW],
    )
    const reserved = await q('claim_due', ['T4', NOW + 300_000, NOW + 61_000, 10, 0])
    expect(reserved.rows.map((row) => row[0])).toEqual(['msg_q4'])
    await q('finalize_failed', [
      'msg_q4',
      'T4',
      NOW + 2,
      0,
      0,
      'unknown',
      'attempts_exhausted',
      'gave up',
    ])
    expect(await run("SELECT status, cap_day FROM messages WHERE id = 'msg_q4'")).toEqual([
      ['failed', DAY],
    ])

    await run("UPDATE messages SET lease_expires_at = ?1 WHERE id = 'msg_q2'", [NOW - 1])
    expect((await q('sweep_expired_leases', [NOW])).changes).toBe(1)
    expect(await run("SELECT status, error_code FROM messages WHERE id = 'msg_q2'")).toEqual([
      ['queued', 'lease_expired'],
    ])
  })

  it('campaign launch, materialization, pause, cancel and completion', async () => {
    await run(
      "INSERT INTO campaign_recipients (id, campaign_id, position, email, created_at, updated_at) VALUES ('rcp_1', 'cmp_1', 0, 'one@x.co', ?1, ?1), ('rcp_2', 'cmp_1', 1, 'two@x.co', ?1, ?1), ('rcp_3', 'cmp_1', 2, 'three@x.co', ?1, ?1)",
      [NOW],
    )
    await run("UPDATE campaigns SET recipients_total = 3 WHERE id = 'cmp_1'")
    expect((await q('campaign_launch', ['cmp_1', 1, NOW, NOW])).changes).toBe(1)
    expect((await run("SELECT status FROM campaigns WHERE id = 'cmp_1'"))[0][0]).toBe('running')
    await run(
      "INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at) VALUES ('att_deck', 'att/att_deck', 'outbound', 'base64', 'deck.pdf', 'application/pdf', 10, ?1)",
      [NOW],
    )
    await run(
      "INSERT INTO campaign_attachments (campaign_id, attachment_id, position) VALUES ('cmp_1', 'att_deck', 0)",
    )
    for (const [recipient, message] of [
      ['rcp_1', 'msg_c1'],
      ['rcp_2', 'msg_c2'],
    ]) {
      await q('campaign_materialize_message', [
        message,
        'sales@weaveward.com',
        null,
        null,
        JSON.stringify(['x@x.co']),
        'S',
        'B',
        '{}',
        'cmp_1',
        recipient,
        NOW,
        'usr_1',
      ])
      await q('campaign_materialize_attachments', [message, 'cmp_1'])
      await q('campaign_materialize_recipient', [recipient, message, NOW])
    }
    await q('campaign_materialize_message', [
      'msg_c1b',
      'sales@weaveward.com',
      null,
      null,
      JSON.stringify(['x@x.co']),
      'S',
      'B',
      '{}',
      'cmp_1',
      'rcp_1',
      NOW,
      'usr_1',
    ])
    expect((await run("SELECT COUNT(*) FROM messages WHERE campaign_id = 'cmp_1'"))[0][0]).toBe(2)
    expect(
      (
        await run("SELECT COUNT(*) FROM message_attachments WHERE attachment_id = 'att_deck'")
      )[0][0],
    ).toBe(2)

    await q('campaign_pause', ['cmp_1', 'user', NOW])
    const whilePaused = await q('claim_due', ['T5', NOW + 300_000, NOW + 1, 10, 1])
    expect(whilePaused.rows.every((row) => row[1] !== 'campaign')).toBe(true)
    for (const row of whilePaused.rows) {
      await run(
        "UPDATE messages SET status = 'queued', lease_token = NULL, lease_expires_at = NULL WHERE id = ?1",
        [row[0]],
      )
    }
    await q('campaign_resume', ['cmp_1', NOW + 2])
    expect(await run("SELECT status, paused_reason FROM campaigns WHERE id = 'cmp_1'")).toEqual([
      ['running', null],
    ])
    const afterResume = await q('claim_due', ['T6', NOW + 300_000, NOW + 3, 10, 1])
    expect(
      afterResume.rows
        .filter((row) => row[1] === 'campaign')
        .map((row) => row[0])
        .sort(),
    ).toEqual(['msg_c1', 'msg_c2'])
    await q('finalize_sent', ['msg_c1', 'T6', 're_c1', NOW + 10])
    await q('hook_recipient_sent', ['msg_c1', 'rcp_1', NOW + 10])
    expect((await run("SELECT status FROM campaign_recipients WHERE id = 'rcp_1'"))[0][0]).toBe(
      'sent',
    )

    await q('campaign_skip_recipient', ['rcp_3', 'suppressed', NOW])
    await run(
      "UPDATE messages SET status = 'queued', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = ?1 WHERE id = 'msg_c2'",
      [NOW],
    )
    await env.DB.batch(
      [
        'campaign_cancel_campaign',
        'campaign_cancel_pending',
        'campaign_cancel_messages',
        'campaign_cancel_queued',
      ].map((name) => env.DB.prepare(STMTS[name]).bind('cmp_1', NOW + 20)),
    )
    expect((await run("SELECT status FROM campaigns WHERE id = 'cmp_1'"))[0][0]).toBe('canceled')
    expect((await run("SELECT status FROM messages WHERE id = 'msg_c2'"))[0][0]).toBe('canceled')
    expect((await run("SELECT status FROM campaign_recipients WHERE id = 'rcp_2'"))[0][0]).toBe(
      'canceled',
    )
    expect((await run("SELECT status FROM campaign_recipients WHERE id = 'rcp_1'"))[0][0]).toBe(
      'sent',
    )
    expect((await q('campaign_cancel_campaign', ['cmp_1', NOW + 30])).changes).toBe(0)

    await run(
      "INSERT INTO campaigns (id, name, status, from_address, launched_at, created_at, updated_at) VALUES ('cmp_2', 'Done', 'running', 'sales@weaveward.com', ?1, ?1, ?1)",
      [NOW],
    )
    expect((await q('campaign_complete', ['cmp_2', NOW])).changes).toBe(1)
  })

  it('the hunt: single flight, guarded commits, stale steppers, cancel', async () => {
    const criteria = JSON.stringify({
      batch: 'winter-2025',
      team_size: { min: 1, max: 10 },
      industry: null,
      limit: null,
      dry_run: false,
    })
    await q('hunt_start', ['hnt_1', criteria, 0, null, 'usr_1', NOW])
    await expect(q('hunt_start', ['hnt_2', criteria, 0, null, 'usr_1', NOW])).rejects.toThrow(
      /UNIQUE constraint failed/,
    )
    expect((await q('applications_reset', [null])).changes).toBe(0)
    expect((await run('SELECT COUNT(*) FROM applications'))[0][0]).toBe(1)
    expect((await q('hunt_claim_lease', ['H1', NOW + 240_000, NOW])).rows).toHaveLength(1)
    expect((await q('hunt_claim_lease', ['H2', NOW + 240_000, NOW + 1])).rows).toEqual([])

    const startup = JSON.stringify({ slug: 'beta-labs', name: 'Beta Labs' })
    await q('hunt_insert_candidates', [
      'hnt_1',
      0,
      'acme-ai',
      'Acme AI',
      startup,
      1,
      'beta-labs',
      'Beta Labs',
      startup,
    ])
    await q('hunt_mark_running', ['hnt_1', 'H1', 2, NOW])
    const commitAlreadyProcessed = async () => {
      await q('hunt_commit_advance', ['hnt_1', 'H1', 0, 'already_processed', NOW])
      await q('hunt_commit_event', [
        'hnt_1',
        'H1',
        0,
        'acme-ai',
        'Acme AI',
        'already_processed',
        null,
        null,
        null,
        NOW,
      ])
    }
    await commitAlreadyProcessed()
    await q('hunt_commit_candidate', ['hnt_1', 'H1', 0])
    await commitAlreadyProcessed()
    expect(
      await run("SELECT cursor, already_processed, processed FROM hunt_runs WHERE id = 'hnt_1'"),
    ).toEqual([[1, 1, 0]])
    expect((await run("SELECT COUNT(*) FROM hunt_events WHERE run_id = 'hnt_1'"))[0][0]).toBe(1)

    await q('hunt_candidate_attempt', ['hnt_1', 'H1', 1])
    const contact = JSON.stringify({ email: 'hi@beta.dev', founder: null, origin: 'scraped' })
    const email = JSON.stringify({ to: 'hi@beta.dev', subject: 's', body: 'b' })
    expect(
      (await q('hunt_candidate_claim', ['hnt_1', 'H1', 1, 'msg_h1', contact, email])).changes,
    ).toBe(1)
    expect(
      (await q('hunt_candidate_claim', ['hnt_1', 'STALE', 1, 'msg_h2', contact, email])).changes,
    ).toBe(0)
    await q('hunt_candidate_revert', ['hnt_1', 'H1', 1])
    await q('hunt_candidate_claim', ['hnt_1', 'H1', 1, 'msg_h1', contact, email])
    await q('hunt_commit_advance', ['hnt_1', 'H1', 1, 'send_failed', NOW])
    await q('hunt_commit_event', [
      'hnt_1',
      'H1',
      1,
      'beta-labs',
      'Beta Labs',
      'send_failed',
      'mailer error: Resend responded 422 Unprocessable Entity: {}',
      contact,
      email,
      NOW,
    ])
    await q('hunt_commit_candidate', ['hnt_1', 'H1', 1])
    await q('hunt_commit_application', ['hnt_1', 'STALE', 1, 'gamma', 'Gamma', null, 'SKIPPED'])
    expect((await run("SELECT COUNT(*) FROM applications WHERE yc_slug = 'gamma'"))[0][0]).toBe(0)
    expect(
      await run("SELECT cursor, send_failed, processed FROM hunt_runs WHERE id = 'hnt_1'"),
    ).toEqual([[2, 1, 1]])
    await expectFail(
      "INSERT INTO hunt_events (run_id, position, slug, company_name, outcome_kind, created_at) VALUES ('hnt_1', 5, 'x', 'X', 'send_failed', 1)",
    )
    await expectFail(
      "INSERT INTO hunt_events (run_id, position, slug, company_name, outcome_kind, outcome_detail, created_at) VALUES ('hnt_1', 6, 'x', 'X', 'applied', 'nope', 1)",
    )
    await q('hunt_step_error', ['hnt_1', 'H1', 'boom', NOW])
    await q('hunt_finish', ['hnt_1', 'H1', 'succeeded', NOW + 9, null, 0])
    expect(
      await run("SELECT status, active_slot, finished_at FROM hunt_runs WHERE id = 'hnt_1'"),
    ).toEqual([['succeeded', null, NOW + 9]])
    await q('hunt_start', ['hnt_3', criteria, 1, 5, 'usr_2', NOW + 10])
    expect((await q('hunt_cancel', [NOW + 11])).rows).toEqual([['hnt_3']])
    expect((await q('applications_reset', ['acme-ai'])).changes).toBe(1)
  })

  it('inbound dedupe, webhooks, suppressions and the directory cache', async () => {
    const inbound: Value[] = [
      'inb_1',
      NOW,
      'jane@acme.ai',
      'sales@weaveward.com',
      'jane@acme.ai',
      'Jane',
      null,
      '[]',
      '[]',
      'Re: hi',
      null,
      '<abc@acme.ai>',
      null,
      '[]',
      '<abc@acme.ai>',
      null,
      1200,
      'pending',
    ]
    expect((await q('inbound_insert_headers', inbound)).changes).toBe(1)
    expect((await q('inbound_insert_headers', ['inb_2', ...inbound.slice(1)])).changes).toBe(0)

    await q('webhook_event_insert', ['msg_svix_1', 'email.delivered', 're_c1', 'processed', NOW])
    await expectFail(STMTS.webhook_event_insert, [
      'msg_svix_1',
      'email.delivered',
      're_c1',
      'processed',
      NOW,
    ])
    await q('webhook_delivery_update', ['re_c1', 'delivered', null, NOW, '<id@resend>', 2])
    await q('webhook_delivery_update', ['re_c1', 'delayed', null, NOW, null, 1])
    expect(
      await run("SELECT delivery_status, provider_message_id FROM messages WHERE id = 'msg_c1'"),
    ).toEqual([['delivered', '<id@resend>']])
    await q('webhook_delivery_update', ['re_c1', 'complained', null, NOW, null, 4])
    expect((await run("SELECT delivery_status FROM messages WHERE id = 'msg_c1'"))[0][0]).toBe(
      'complained',
    )
    await q('suppression_insert', ['x@x.co', 'complaint', null, 'msg_c1', null, NOW])
    await q('suppression_insert', ['x@x.co', 'bounce', null, 'msg_c1', null, NOW])
    expect((await run("SELECT reason FROM suppressions WHERE address = 'x@x.co'"))[0][0]).toBe(
      'complaint',
    )
    await q('suppression_insert', ['@spam.example', 'manual', null, null, 'usr_1', NOW])
    const suppressed = await q('suppressed_among', [
      JSON.stringify(['x@x.co', 'ok@fine.co', 'bob@spam.example']),
      JSON.stringify(['@x.co', '@fine.co', '@spam.example']),
    ])
    expect(suppressed.rows.map((row) => row[0]).sort()).toEqual(['@spam.example', 'x@x.co'])

    await env.DB.batch(
      [
        ['winter-2025', 0, 'zeta', 3, 'zeta', 'fintech | payments', 'zeta\u001fpay', '{}'],
        ['winter-2025', 1, 'alpha', 3, 'alpha', 'fintech', 'alpha\u001fai', '{}'],
        ['winter-2025', 2, 'beta', 8, 'beta', 'b2b', 'beta\u001fsaas', '{}'],
        ['winter-2025', 3, 'alpha2', 3, 'alpha', 'fintech', 'alpha\u001fai', '{}'],
      ].map((values) =>
        env.DB.prepare(
          'INSERT INTO yc_companies (batch_slug, source_index, slug, team_size, name_lower, industry_haystack, search_text, startup_json) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)',
        ).bind(...values),
      ),
    )
    await q('applications_upsert', ['zeta', 'Zeta', null, null, 'SKIPPED'])
    expect((await q('explore_totals', ['winter-2025', 1, 10, 'fin'])).rows[0]).toEqual([3, 1])
    expect((await q('explore_visible_total', ['winter-2025', 1, 10, 1, null])).rows[0][0]).toBe(3)
    const page = await q('explore_page', ['winter-2025', 1, 10, 0, null, 10, 0])
    expect(page.rows.map((row) => row[1])).toEqual(['SKIPPED', null, null, null])
  })

  it('CHECK constraints reject the illegal states of 4.0', async () => {
    for (const sql of [
      "INSERT INTO messages (id, kind, status, created_at, updated_at) VALUES ('m_x', 'compose', 'sending', 1, 1)",
      "INSERT INTO messages (id, kind, status, created_at, updated_at) VALUES ('m_y', 'compose', 'sent', 1, 1)",
      "INSERT INTO messages (id, kind, status, quota_cost, cap_day, created_at, updated_at) VALUES ('m_z', 'compose', 'draft', 1, '2026-10-25', 1, 1)",
      "INSERT INTO messages (id, kind, status, created_at, updated_at) VALUES ('m_w', 'outreach', 'draft', 1, 1)",
      "INSERT INTO messages (id, kind, status, created_at, updated_at) VALUES ('m_v', 'campaign', 'draft', 1, 1)",
      "INSERT INTO messages (id, kind, status, created_at, updated_at) VALUES ('m_u', 'compose', 'failed', 1, 1)",
      "INSERT INTO campaigns (id, name, status, created_at, updated_at) VALUES ('c_x', 'X', 'running', 1, 1)",
      "INSERT INTO campaigns (id, name, status, launched_at, created_at, updated_at) VALUES ('c_y', 'Y', 'paused', 1, 1, 1)",
      "INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, created_at, updated_at) VALUES ('h_x', 'running', 1, '{}', 0, 1, 1)",
      "INSERT INTO audit_log (at, actor_type, action, summary) VALUES (1, 'user', 'NotAnAction', 'x')",
      "INSERT INTO daily_counters (day, name, value) VALUES ('25-10-2026', 'kv_writes', 1)",
    ]) {
      await expectFail(sql)
    }
  })

  it('cleanup and quota statements run', async () => {
    const cleanup: [string, Value[]][] = [
      ['cleanup_core', [NOW + 100 * DAY_MS]],
      ['cleanup_core_failures', [NOW]],
      ['cleanup_core_audit', [NOW]],
      ['cleanup_core_counters', ['2026-10-11']],
      ['cleanup_mail_webhooks', [NOW + 31 * DAY_MS]],
      ['cleanup_mail_drafts', [NOW + 91 * DAY_MS]],
      ['cleanup_mail_html', [NOW]],
      ['cleanup_mail_inbound_blobs_mark', [NOW]],
      ['cleanup_mail_inbound_blobs', [NOW]],
      ['cleanup_mail_inbound_rows', [NOW - 1]],
      ['cleanup_mail_orphans', [NOW + 8 * DAY_MS]],
      ['cleanup_mail_orphan_delete', ['att_none']],
      ['cleanup_leads_runs', []],
      ['cleanup_leads_directory', [NOW]],
      ['cleanup_leads_syncs', [NOW]],
      ['quota_usage', [DAY]],
      ['quota_cap', [50]],
    ]
    for (const [name, params] of cleanup) await q(name, params)
    const orphans = await q('cleanup_mail_orphans', [NOW + 8 * DAY_MS])
    expect(orphans.rows.map((row) => row[0])).not.toContain('att_resume')
    expect(orphans.rows.map((row) => row[0])).not.toContain('att_deck')
  })

  it('pause, heartbeat, per-message suppression and the remaining helpers', async () => {
    expect((await q('load_pause')).rows).toEqual([[null, 'ok']])
    await q('provider_health_update', ['quota_exhausted', 'daily quota', NOW + 3_600_000, NOW])
    expect((await q('load_pause')).rows).toEqual([[NOW + 3_600_000, 'quota_exhausted']])
    await q('provider_health_update', ['ok', null, null, NOW])
    await q('heartbeat_start', [NOW])
    await q('heartbeat_finish', [NOW + 500, JSON.stringify({ steps: {}, errors: [] }), 0])
    expect(
      await run('SELECT last_tick_finished_at, consecutive_tick_errors FROM scheduler_state'),
    ).toEqual([[NOW + 500, 0]])
    await q('heartbeat_finish', [
      NOW + 600,
      JSON.stringify({ steps: {}, errors: [{ step: 'x' }] }),
      1,
    ])
    expect((await run('SELECT consecutive_tick_errors FROM scheduler_state'))[0][0]).toBe(1)

    await run(
      "INSERT INTO messages (id, kind, status, from_address, to_json, cc_json, bcc_json, created_at, updated_at) VALUES ('msg_s1', 'compose', 'draft', 'sales@weaveward.com', '[\"ok@fine.co\"]', '[\"x@x.co\"]', '[\"bob@spam.example\"]', ?1, ?1)",
      [NOW],
    )
    const forMessage = await q('suppressed_for_message', ['msg_s1'])
    expect(forMessage.rows.map((row) => row[0]).sort()).toEqual(['@spam.example', 'x@x.co'])

    await run(
      "INSERT INTO messages (id, kind, status, yc_slug, from_address, to_json, lease_token, lease_expires_at, attempts, created_at, updated_at) VALUES ('msg_r1', 'outreach', 'sending', 'delta', 'sales@weaveward.com', '[\"d@delta.co\"]', 'LR', ?1, 1, ?2, ?2)",
      [NOW + 300_000, NOW],
    )
    expect((await q('reserve_quota', ['msg_r1', 'LR', DAY, NOW, 50])).changes).toBe(0)
    await run('UPDATE outreach_profile SET daily_limit = 5 WHERE id = 1')
    expect((await q('reserve_quota', ['msg_r1', 'LR', DAY, NOW, 50])).changes).toBe(1)

    expect(
      Number((await q('unreserved_due_cost', [NOW + 10 ** 9])).rows[0][0]),
    ).toBeGreaterThanOrEqual(1)
    await q('campaigns_running')
    await q('campaign_mark_materialized', ['cmp_2', NOW])
    expect((await q('campaign_bounce_stats', ['cmp_1'])).rows[0]).toEqual([1, 0])

    await run(
      "INSERT INTO campaigns (id, name, status, from_address, created_at, updated_at, recipients_total) VALUES ('cmp_3', 'Vars', 'draft', 'sales@weaveward.com', ?1, ?1, 2)",
      [NOW],
    )
    await run(
      "INSERT INTO campaign_recipients (id, campaign_id, position, email, variables_json, created_at, updated_at) VALUES ('rcp_a', 'cmp_3', 0, 'a@x.co', '{\"company\":\"Acme\"}', ?1, ?1), ('rcp_b', 'cmp_3', 1, 'b@x.co', '{\"company\":\"  \"}', ?1, ?1)",
      [NOW],
    )
    expect((await q('campaign_missing_count', ['cmp_3', 'company'])).rows[0][0]).toBe(1)
    await q('campaign_skip_missing', ['cmp_3', 'company', NOW])
    expect(
      await run("SELECT status, skip_reason FROM campaign_recipients WHERE id = 'rcp_b'"),
    ).toEqual([['skipped', 'missing_variables']])
    expect(
      (await q('campaign_pending_recipients', ['cmp_3', 10])).rows.map((row) => row[0]),
    ).toEqual(['rcp_a'])

    const criteria = JSON.stringify({
      batch: 'w25',
      team_size: { min: 1, max: 10 },
      industry: null,
      limit: null,
      dry_run: false,
    })
    const startup = JSON.stringify({ slug: 'beta-labs', name: 'Beta Labs' })
    await q('hunt_start', ['hnt_4', criteria, 1, null, 'usr_1', NOW + 20])
    await q('hunt_claim_lease', ['H4', NOW + 300_000, NOW + 21])
    expect((await q('hunt_prepare_attempt', ['hnt_4', 'H4', NOW + 21])).changes).toBe(1)
    await q('hunt_insert_candidates', [
      'hnt_4',
      0,
      'acme-ai',
      'Acme AI',
      startup,
      1,
      'omega',
      'Omega',
      startup,
    ])
    await q('hunt_mark_running', ['hnt_4', 'H4', 2, NOW + 22])
    expect((await q('hunt_window', ['hnt_4', 0])).rows.map((row) => row[1])).toEqual([
      'acme-ai',
      'omega',
    ])
    await q('applications_upsert', ['acme-ai', 'Acme AI', null, 'jane@acme.ai', 'APPLIED'])
    expect((await q('hunt_existing', [JSON.stringify(['acme-ai', 'omega'])])).rows).toEqual([
      ['acme-ai'],
    ])
    expect((await q('hunt_remaining', [await today(), 50])).rows[0][4]).toBe(5)
    expect((await q('hunt_latest')).rows[0][0]).toBe('hnt_4')
    expect((await q('hunt_events_for_run', ['hnt_1'])).rows.map((row) => row[3])).toEqual([
      'already_processed',
      'send_failed',
    ])
    expect((await q('mail_counts', [NOW - DAY_MS])).rows[0]).toHaveLength(5)
  })
})
