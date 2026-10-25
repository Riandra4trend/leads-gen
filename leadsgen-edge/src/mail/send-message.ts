import type { TDispatch, TSendResult } from '../contracts/api'
import type { AppContext } from '../contracts/http'
import type { SendOutcome } from '../contracts/mail'
import type { Deps } from '../deps'
import { guardedAuditStatement } from '../lib/audit'
import { apiError } from '../lib/errors'
import { isoFromMs, nextUtcMidnight, utcDay } from '../lib/time'
import type { ProviderHealth } from '../scheduler/heartbeat'
import { actorOf, requireUser } from '../security/gate'
import { displayName, mailerReady, notFound } from './api-helpers'
import { describeRecipients, quoted } from './audit'
import { claimInlineStatement, LOAD_PAUSE_SQL } from './claims'
import { invalidState, readVersion, versionConflict } from './drafts'
import { loadMessage } from './messages-repo'
import {
  resolveScheduledAt,
  validateForSend,
  type SendContent,
  type StoredDraft,
} from './send-validation'
import { suppressedAmong } from './suppressions'

const SEND_ROW_SQL = `SELECT id, kind, status, version, from_address, from_name, reply_to, to_json, cc_json,
  bcc_json, subject, body_text
FROM messages WHERE id = ?1`

const ATTACHMENT_SIZES_SQL = `SELECT a.size_bytes FROM message_attachments ma
JOIN attachments a ON a.id = ma.attachment_id
WHERE ma.message_id = ?1`

export const CAP_USAGE_SQL = `SELECT
  (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?1) AS sent_today,
  (SELECT COALESCE(daily_send_cap, ?2) FROM app_config WHERE id = 1) AS daily_cap`

const CONTENT_COLUMNS = `from_address = ?3, from_name = ?4, reply_to = ?5, to_json = ?6, cc_json = ?7,
    bcc_json = ?8, subject = ?9`

// Content is frozen as it leaves draft, so every attempt sends the same payload under one key.
export const FREEZE_CONTENT_SQL = `UPDATE messages SET ${CONTENT_COLUMNS}
WHERE id = ?1 AND version = ?2 AND status IN ('draft', 'scheduled')`

export const SCHEDULE_SQL = `UPDATE messages
SET status = 'scheduled', ${CONTENT_COLUMNS}, scheduled_at = ?10, next_attempt_at = ?10,
    version = version + 1, updated_at = ?11
WHERE id = ?1 AND version = ?2 AND status = 'draft'`

export const QUEUE_UNTIL_SQL = `UPDATE messages
SET status = 'queued', ${CONTENT_COLUMNS}, next_attempt_at = ?10, version = version + 1, updated_at = ?11
WHERE id = ?1 AND version = ?2 AND status IN ('draft', 'scheduled')`

type SendRow = StoredDraft & { id: string; kind: string; status: string; version: number }
export type PauseRow = { mail_paused_until: number | null; provider_health: ProviderHealth }
export type CapRow = { sent_today: number; daily_cap: number }

function contentParams(
  id: string,
  version: number,
  content: SendContent,
): (string | number | null)[] {
  return [
    id,
    version,
    content.fromAddress,
    content.fromName,
    content.replyTo,
    JSON.stringify(content.to),
    JSON.stringify(content.cc),
    JSON.stringify(content.bcc),
    content.subject,
  ]
}

function dailyCapReached(cap: CapRow, now: number, currentVersion: number): never {
  throw apiError(
    'daily_cap_reached',
    `no sends left today (${cap.sent_today} of ${cap.daily_cap} used); the cap resets at 00:00 UTC`,
    {
      sent_today: cap.sent_today,
      daily_cap: cap.daily_cap,
      resets_at: isoFromMs(nextUtcMidnight(now)),
      current_version: currentVersion,
    },
  )
}

async function explainConflict(
  db: D1Database,
  id: string,
  expectedVersion: number,
): Promise<never> {
  const current = await readVersion(db, id)
  if (current === null) notFound('message')
  if (current.version !== expectedVersion) versionConflict(current.version)
  invalidState(current.status, `a ${current.status} message cannot be sent`)
}

function queuedDetail(outcome: Extract<SendOutcome, { state: 'queued' }>): string {
  const at = isoFromMs(outcome.nextAttemptAt)
  if (outcome.reason === 'unknown_outcome') {
    return `Resend did not confirm the send (${outcome.detail}); it will be retried automatically at ${at}`
  }
  return `${outcome.detail} Next attempt at ${at}.`
}

export function toDispatch(outcome: SendOutcome): TDispatch {
  switch (outcome.state) {
    case 'sent':
      return { state: 'sent', detail: null }
    case 'queued':
      return { state: 'queued', detail: queuedDetail(outcome) }
    case 'failed':
      return { state: 'failed', detail: outcome.detail }
    case 'cap_reached':
      return { state: 'queued', detail: 'The daily send cap is reached.' }
  }
}

export function pauseDetail(pause: PauseRow): string {
  const at = isoFromMs(pause.mail_paused_until ?? 0)
  return pause.provider_health === 'quota_exhausted'
    ? `Resend quota exhausted; sending resumes at ${at}`
    : `Resend rejected the API key or sender configuration; sending resumes at ${at}`
}

async function result(deps: Deps, id: string, dispatch: TDispatch): Promise<TSendResult> {
  const message = await loadMessage(deps.db, id)
  if (message === null) notFound('message')
  return { message, dispatch }
}

// POST /api/mail/messages/:id/send (7.2): schedule, or claim and dispatch inside the request.
export async function sendMessage(
  c: AppContext,
  id: string,
  input: { version: number; scheduled_at?: string | null },
): Promise<TSendResult> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const now = deps.clock.now()
  const [messages, sizes, pauses, caps] = await db.batch([
    db.prepare(SEND_ROW_SQL).bind(id),
    db.prepare(ATTACHMENT_SIZES_SQL).bind(id),
    db.prepare(LOAD_PAUSE_SQL),
    db.prepare(CAP_USAGE_SQL).bind(utcDay(now), deps.config.dailySendCapDefault),
  ])
  const row = messages.results[0] as SendRow | undefined
  if (row === undefined) notFound('message')
  if (row.kind !== 'compose' && row.kind !== 'reply') {
    invalidState(row.status, 'only composed messages and replies are sent here', 'not_sendable')
  }
  if (row.status !== 'draft' && row.status !== 'scheduled') {
    invalidState(row.status, `a ${row.status} message cannot be sent again`)
  }
  if (row.version !== input.version) versionConflict(row.version)

  const scheduledAt = resolveScheduledAt(input.scheduled_at, now)
  const content = validateForSend(
    row,
    (sizes.results as { size_bytes: number }[]).map((attachment) => attachment.size_bytes),
    deps.config.senderDomains,
  )
  const suppressed = await suppressedAmong(db, content.recipients)
  if (suppressed.length > 0) {
    throw apiError(
      'suppressed_recipient',
      `${suppressed.join(', ')} ${suppressed.length === 1 ? 'is' : 'are'} on the suppression list`,
      { addresses: suppressed },
    )
  }

  if (scheduledAt !== null) {
    if (row.status !== 'draft') {
      invalidState(
        row.status,
        'this message is already scheduled; edit it to pick a new time',
        'already_scheduled',
      )
    }
    // The audit checks the state SCHEDULE_SQL requires, so both apply or neither does.
    const [, scheduled] = await db.batch([
      guardedAuditStatement(
        db,
        {
          at: now,
          actor: actorOf(c),
          action: 'mail.scheduled',
          subjectType: 'message',
          subjectId: id,
          summary: `${displayName(user)} scheduled ${quoted(content.subject)} to ${describeRecipients(content.recipients)} for ${isoFromMs(scheduledAt)}`,
          detail: {
            message_id: id,
            scheduled_at: isoFromMs(scheduledAt),
            recipients: content.recipients.length,
          },
          ip: c.var.clientIp,
          requestId: c.var.requestId,
        },
        "EXISTS (SELECT 1 FROM messages WHERE id = ? AND version = ? AND status = 'draft')",
        [id, input.version],
      ),
      db.prepare(SCHEDULE_SQL).bind(...contentParams(id, input.version, content), scheduledAt, now),
    ])
    if ((scheduled.meta.changes ?? 0) === 0) await explainConflict(db, id, input.version)
    return result(deps, id, { state: 'scheduled', detail: null })
  }

  if (!mailerReady(deps)) {
    throw apiError('not_configured', 'sending is not configured: RESEND_API_KEY is missing')
  }
  const pause = pauses.results[0] as PauseRow | undefined
  if (pause !== undefined && pause.mail_paused_until !== null && pause.mail_paused_until > now) {
    const [queued] = await db.batch([
      db
        .prepare(QUEUE_UNTIL_SQL)
        .bind(...contentParams(id, input.version, content), pause.mail_paused_until, now),
    ])
    if ((queued.meta.changes ?? 0) === 0) await explainConflict(db, id, input.version)
    return result(deps, id, { state: 'queued', detail: pauseDetail(pause) })
  }
  const cap = (caps.results[0] as CapRow | undefined) ?? {
    sent_today: 0,
    daily_cap: deps.config.dailySendCapDefault,
  }
  if (content.recipients.length > cap.daily_cap - cap.sent_today) {
    dailyCapReached(cap, now, row.version)
  }

  const leaseToken = deps.ids.newId('lease')
  const [, claimed] = await db.batch([
    db.prepare(FREEZE_CONTENT_SQL).bind(...contentParams(id, input.version, content)),
    claimInlineStatement(db, { id, version: input.version, leaseToken, now }),
  ])
  if (claimed.results.length === 0) await explainConflict(db, id, input.version)

  const outcome = await deps.pipeline.dispatchClaimed(id, leaseToken, c.var.budget, {
    revertOnCap: row.status as 'draft' | 'scheduled',
  })
  if (outcome.state === 'cap_reached') {
    const [latest, current] = await Promise.all([
      db.prepare(CAP_USAGE_SQL).bind(utcDay(now), deps.config.dailySendCapDefault).first<CapRow>(),
      readVersion(db, id),
    ])
    dailyCapReached(latest ?? cap, now, current?.version ?? row.version + 1)
  }
  return result(deps, id, toDispatch(outcome))
}
