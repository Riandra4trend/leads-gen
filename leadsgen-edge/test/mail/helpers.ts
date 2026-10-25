import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import type { MessageKind, MessageStatus } from '../../src/contracts/mail'
import type { TickContext, TickSummary } from '../../src/contracts/scheduler'
import { createDeps, type Deps, type DepsOverrides } from '../../src/deps'
import type { Env } from '../../src/env'
import { createBudget, CPU_UNITS, REQUEST_LIMITS, TICK_LIMITS } from '../../src/lib/budget'
import { campaignStep, dispatchStep, sweepStep } from '../../src/mail/steps'
import { fixedClock, TEST_NOW, type FixedClock } from '../support/clock'
import { fakeLeadsInfo } from '../support/fake-leads-info'
import { fakeMailer, type FakeMailer, type FakeMailerStep } from '../support/fake-mailer'
import { sequentialIds } from '../support/ids'

export const NOW = TEST_NOW
export const TODAY = '2026-10-25'
export const MINUTE = 60_000
export const HOUR = 60 * MINUTE

export type MessageSeed = {
  id: string
  kind?: MessageKind
  status?: MessageStatus
  priority?: number
  from?: string
  fromName?: string | null
  replyTo?: string | null
  to?: string[]
  cc?: string[]
  bcc?: string[]
  subject?: string
  body?: string
  headers?: Record<string, string>
  threadKey?: string | null
  scheduledAt?: number | null
  nextAttemptAt?: number | null
  attempts?: number
  maxAttempts?: number
  generation?: number
  firstUsedAt?: number | null
  leaseToken?: string | null
  leaseExpiresAt?: number | null
  capDay?: string | null
  quotaCost?: number
  providerId?: string | null
  sentAt?: number | null
  failureClass?: string | null
  errorCode?: string | null
  failedAt?: number | null
  canceledAt?: number | null
  campaignId?: string | null
  campaignRecipientId?: string | null
  ycSlug?: string | null
  contextJson?: string | null
  replyToInboundId?: string | null
  createdBy?: string | null
  createdAt?: number
  version?: number
}

export async function insertMessage(db: D1Database, seed: MessageSeed): Promise<void> {
  const status = seed.status ?? 'queued'
  const to = seed.to ?? ['jane@acme.ai']
  const cc = seed.cc ?? []
  const bcc = seed.bcc ?? []
  const createdAt = seed.createdAt ?? NOW
  const capDay = seed.capDay ?? null
  await db
    .prepare(
      `INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to, to_json, cc_json,
         bcc_json, subject, body_text, headers_json, thread_key, scheduled_at, next_attempt_at, attempts,
         max_attempts, idem_generation, idem_first_used_at, lease_token, lease_expires_at, quota_cost, cap_day,
         provider_id, sent_at, failure_class, error_code, failed_at, campaign_id, campaign_recipient_id, yc_slug,
         context_json, reply_to_inbound_id, created_by, version, created_at, canceled_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21,
         ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37, ?38, ?37)`,
    )
    .bind(
      seed.id,
      seed.kind ?? 'compose',
      status,
      seed.priority ?? 50,
      seed.from ?? 'sales@weaveward.com',
      seed.fromName ?? null,
      seed.replyTo ?? null,
      JSON.stringify(to),
      JSON.stringify(cc),
      JSON.stringify(bcc),
      seed.subject ?? 'Hello',
      seed.body ?? 'Body text',
      JSON.stringify(seed.headers ?? {}),
      seed.threadKey ?? null,
      seed.scheduledAt ?? (status === 'scheduled' ? NOW : null),
      seed.nextAttemptAt ?? (status === 'scheduled' || status === 'queued' ? NOW : null),
      seed.attempts ?? 0,
      seed.maxAttempts ?? 6,
      seed.generation ?? 1,
      seed.firstUsedAt ?? null,
      seed.leaseToken ?? null,
      seed.leaseExpiresAt ?? null,
      seed.quotaCost ?? (capDay === null ? 0 : to.length + cc.length + bcc.length),
      capDay,
      seed.providerId ?? null,
      seed.sentAt ?? null,
      seed.failureClass ?? null,
      seed.errorCode ?? null,
      seed.failedAt ?? null,
      seed.campaignId ?? null,
      seed.campaignRecipientId ?? null,
      seed.ycSlug ?? null,
      seed.contextJson ?? null,
      seed.replyToInboundId ?? null,
      seed.createdBy ?? null,
      seed.version ?? 1,
      createdAt,
      seed.canceledAt ?? (status === 'canceled' ? createdAt : null),
    )
    .run()
}

// Puts a queued or scheduled message into `sending` the way claim_due does, for one row.
export async function claimForTest(
  db: D1Database,
  id: string,
  leaseToken: string,
  now: number = NOW,
): Promise<void> {
  await db
    .prepare(
      `UPDATE messages SET status = 'sending', lease_token = ?2, lease_expires_at = ?3,
         attempts = attempts + 1, updated_at = ?4
       WHERE id = ?1`,
    )
    .bind(id, leaseToken, now + 5 * MINUTE, now)
    .run()
}

export type MessageRow = {
  id: string
  kind: string
  status: MessageStatus
  attempts: number
  max_attempts: number
  idem_generation: number
  idem_first_used_at: number | null
  cap_day: string | null
  quota_cost: number
  next_attempt_at: number | null
  lease_token: string | null
  provider_id: string | null
  failure_class: string | null
  error_code: string | null
  last_error: string | null
  to_json: string
  version: number
  updated_at: number
  sent_at: number | null
  failed_at: number | null
  scheduled_at: number | null
  canceled_at: number | null
  from_address: string
  subject: string
}

export async function messageRow(db: D1Database, id: string): Promise<MessageRow> {
  const row = await db.prepare('SELECT * FROM messages WHERE id = ?1').bind(id).first<MessageRow>()
  if (row === null) throw new Error(`message ${id} not found`)
  return row
}

export async function sentToday(db: D1Database, day = TODAY): Promise<number> {
  const row = await db
    .prepare('SELECT COALESCE(SUM(quota_cost), 0) AS used FROM messages WHERE cap_day = ?1')
    .bind(day)
    .first<{ used: number }>()
  return row?.used ?? 0
}

export async function setCap(db: D1Database, cap: number | null): Promise<void> {
  await db.prepare('UPDATE app_config SET daily_send_cap = ?1 WHERE id = 1').bind(cap).run()
}

export async function setOutreachLimit(db: D1Database, limit: number): Promise<void> {
  await db.prepare('UPDATE outreach_profile SET daily_limit = ?1 WHERE id = 1').bind(limit).run()
}

export async function setPause(
  db: D1Database,
  until: number | null,
  health: 'ok' | 'config_error' | 'quota_exhausted',
): Promise<void> {
  await db
    .prepare('UPDATE scheduler_state SET mail_paused_until = ?1, provider_health = ?2 WHERE id = 1')
    .bind(until, health)
    .run()
}

export async function auditActions(db: D1Database): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT action FROM audit_log ORDER BY id')
    .run<{ action: string }>()
  return results.map((row) => row.action)
}

export async function insertAttachment(
  db: D1Database,
  files: KVNamespace,
  options: { id: string; content?: string | null; sizeBytes?: number; createdAt?: number },
): Promise<void> {
  const key = `att/${options.id}`
  await db
    .prepare(
      `INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at)
       VALUES (?1, ?2, 'outbound', 'base64', ?3, 'application/pdf', ?4, ?5)`,
    )
    .bind(options.id, key, `${options.id}.pdf`, options.sizeBytes ?? 4, options.createdAt ?? NOW)
    .run()
  if (options.content !== null) await files.put(key, options.content ?? 'JVBERg==')
}

export async function linkAttachment(
  db: D1Database,
  messageId: string,
  attachmentId: string,
  position = 0,
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO message_attachments (message_id, attachment_id, position) VALUES (?1, ?2, ?3)',
    )
    .bind(messageId, attachmentId, position)
    .run()
}

export type Harness = {
  clock: FixedClock
  mailer: FakeMailer
  overrides: DepsOverrides
  deps(workerEnv?: Env): Deps
}

export function harness(
  options: { script?: FakeMailerStep[]; mailer?: FakeMailer; random?: () => number } = {},
): Harness {
  const clock = fixedClock(NOW)
  const mailer = options.mailer ?? fakeMailer(options.script ?? [])
  const overrides: DepsOverrides = {
    clock,
    mailer,
    ids: sequentialIds(),
    random: options.random ?? (() => 0),
    leads: () => fakeLeadsInfo(),
  }
  return { clock, mailer, overrides, deps: (workerEnv = env) => createDeps(workerEnv, overrides) }
}

export function requestBudget(deps: Deps) {
  return createBudget(REQUEST_LIMITS, deps.clock)
}

// The mail part of a cron tick (sweep, campaigns, dispatch) with the frame's pre-charged budget.
export async function runMailTick(deps: Deps): Promise<TickSummary> {
  const budget = createBudget({ ...TICK_LIMITS, sends: deps.config.sendPerTick }, deps.clock)
  budget.takeAll({ storage: 3, cpu: CPU_UNITS.tick })
  const summary: TickSummary = { steps: {}, errors: [] }
  const ctx = createExecutionContext()
  const tick: TickContext = {
    deps,
    ctx,
    now: deps.clock.now(),
    tickId: deps.ids.newId('tick'),
    budget,
    summary,
    isCleanupTick: false,
  }
  for (const step of [sweepStep, campaignStep, dispatchStep]) await step.run(tick)
  await waitOnExecutionContext(ctx)
  return summary
}
