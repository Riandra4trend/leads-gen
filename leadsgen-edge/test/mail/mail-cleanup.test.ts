import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TickSummary } from '../../src/contracts/scheduler'
import type { Deps } from '../../src/deps'
import { createBudget, TICK_LIMITS } from '../../src/lib/budget'
import { KV_DELETE_CEILING } from '../../src/lib/kv-budget'
import { DAY_MS } from '../../src/lib/time'
import { mailCleanupStep } from '../../src/mail/steps'
import { resetDb } from '../support/db'
import { harness, insertAttachment, insertMessage, linkAttachment, NOW, TODAY } from './helpers'

const db = env.DB

async function runCleanup(deps: Deps, storage = TICK_LIMITS.storage): Promise<TickSummary> {
  const budget = createBudget({ ...TICK_LIMITS, storage, sends: 5 }, deps.clock)
  const summary: TickSummary = { steps: {}, errors: [] }
  const ctx = createExecutionContext()
  await mailCleanupStep.run({
    deps,
    ctx,
    now: deps.clock.now(),
    tickId: 'tick_cleanup',
    budget,
    summary,
    isCleanupTick: true,
  })
  await waitOnExecutionContext(ctx)
  return summary
}

async function inbound(id: string, receivedAt: number, html: string | null = '<p>hi</p>') {
  await db
    .prepare(
      `INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, thread_key, html_body, raw_size,
         parse_status, forward_status)
       VALUES (?1, ?2, 'a@acme.ai', 'sales@weaveward.com', ?3, ?4, 10, 'parsed', 'forwarded')`,
    )
    .bind(id, receivedAt, `inbound:${id}`, html)
    .run()
}

async function ids(table: string, column = 'id'): Promise<string[]> {
  const { results } = await db
    .prepare(`SELECT ${column} AS id FROM ${table} ORDER BY ${column}`)
    .run<{ id: string }>()
  return results.map((row) => row.id)
}

describe('mailCleanupStep (7.11)', () => {
  beforeEach(async () => {
    await resetDb(db)
    const { keys } = await env.FILES.list({ prefix: 'att/' })
    await Promise.all(keys.map((key) => env.FILES.delete(key.name)))
  })

  it('applies every retention rule in one batch', async () => {
    await db.batch([
      db
        .prepare(
          "INSERT INTO webhook_events (svix_id, type, status, received_at) VALUES ('old', 'email.sent', 'processed', ?1)",
        )
        .bind(NOW - 31 * DAY_MS),
      db
        .prepare(
          "INSERT INTO webhook_events (svix_id, type, status, received_at) VALUES ('new', 'email.sent', 'processed', ?1)",
        )
        .bind(NOW - DAY_MS),
    ])
    await insertMessage(db, { id: 'msg_stale', status: 'draft', createdAt: NOW - 91 * DAY_MS })
    await insertMessage(db, { id: 'msg_fresh', status: 'draft', createdAt: NOW - DAY_MS })
    await insertMessage(db, {
      id: 'msg_sent',
      status: 'sent',
      providerId: 're_1',
      sentAt: NOW - 400 * DAY_MS,
      createdAt: NOW - 400 * DAY_MS,
    })
    await inbound('inb_html_old', NOW - 31 * DAY_MS)
    await inbound('inb_html_new', NOW - DAY_MS)
    await inbound('inb_ancient', NOW - 366 * DAY_MS)
    await db.batch([
      db
        .prepare(
          `INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at)
         VALUES ('att_in_old', 'in/inb_html_old/0', 'inbound', 'raw', 'a.pdf', 'application/pdf', 3, ?1)`,
        )
        .bind(NOW - 91 * DAY_MS),
      db.prepare(
        `INSERT INTO inbound_attachments (inbound_id, position, filename, content_type, size_bytes, attachment_id)
         VALUES ('inb_html_old', 0, 'a.pdf', 'application/pdf', 3, 'att_in_old')`,
      ),
    ])

    // html also counts the year-old row it clears before deleting, and D1's change count for the blob
    // delete includes the ON DELETE SET NULL it cascades; the rows below are what matters.
    const summary = await runCleanup(harness().deps())
    expect(summary.steps.mail_cleanup).toMatchObject({
      webhooks: 1,
      drafts: 1,
      inbound: 1,
      orphans: 0,
    })
    expect(await ids('attachments')).toEqual([])
    expect(await ids('webhook_events', 'svix_id')).toEqual(['new'])
    expect(await ids('messages')).toEqual(['msg_fresh', 'msg_sent'])
    expect(await ids('inbound_messages')).toEqual(['inb_html_new', 'inb_html_old'])
    expect(
      await db
        .prepare("SELECT html_body, html_omitted FROM inbound_messages WHERE id = 'inb_html_old'")
        .first(),
    ).toEqual({ html_body: null, html_omitted: 1 })
    expect(
      await db.prepare("SELECT html_body FROM inbound_messages WHERE id = 'inb_html_new'").first(),
    ).toEqual({ html_body: '<p>hi</p>' })
    expect(
      await db.prepare('SELECT attachment_id, not_stored_reason FROM inbound_attachments').first(),
    ).toEqual({ attachment_id: null, not_stored_reason: 'expired' })
  })

  it('removes week-old unreferenced uploads, the row first and the KV object after', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_orphan', createdAt: NOW - 8 * DAY_MS })
    await insertAttachment(db, env.FILES, { id: 'att_young', createdAt: NOW - 2 * DAY_MS })
    await insertAttachment(db, env.FILES, { id: 'att_linked', createdAt: NOW - 30 * DAY_MS })
    await insertAttachment(db, env.FILES, { id: 'att_resume', createdAt: NOW - 30 * DAY_MS })
    await insertMessage(db, { id: 'msg_draft', status: 'draft' })
    await linkAttachment(db, 'msg_draft', 'att_linked')
    await db
      .prepare("UPDATE outreach_profile SET resume_attachment_id = 'att_resume' WHERE id = 1")
      .run()

    const summary = await runCleanup(harness().deps())
    expect(summary.steps.mail_cleanup).toMatchObject({ orphans: 1 })
    expect(await ids('attachments')).toEqual(['att_linked', 'att_resume', 'att_young'])
    expect(await env.FILES.get('att/att_orphan')).toBeNull()
    expect(await env.FILES.get('att/att_young')).toBe('JVBERg==')
    const deletes = await db
      .prepare("SELECT value FROM daily_counters WHERE day = ?1 AND name = 'kv_deletes'")
      .bind(TODAY)
      .first<{ value: number }>()
    expect(deletes?.value).toBe(1)
  })

  it('leaves orphans for later when the delete budget or the tick budget is spent', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_orphan', createdAt: NOW - 8 * DAY_MS })
    await db
      .prepare("INSERT INTO daily_counters (day, name, value) VALUES (?1, 'kv_deletes', ?2)")
      .bind(TODAY, KV_DELETE_CEILING)
      .run()
    await runCleanup(harness().deps())
    expect(await ids('attachments')).toEqual(['att_orphan'])
    expect(await env.FILES.get('att/att_orphan')).toBe('JVBERg==')

    await db.prepare('DELETE FROM daily_counters').run()
    await runCleanup(harness().deps(), 2)
    expect(await ids('attachments')).toEqual(['att_orphan'])
    await runCleanup(harness().deps(), 0)
    expect(await ids('attachments')).toEqual(['att_orphan'])
  })
})
