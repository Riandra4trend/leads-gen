import type { TMessage } from '../contracts/api'
import type { AppContext } from '../contracts/http'
import type { FailureClass, MessageKind, SendHookContext } from '../contracts/mail'
import { guardedAuditStatement } from '../lib/audit'
import { actorOf, requireUser } from '../security/gate'
import { displayName, notFound } from './api-helpers'
import { describeRecipients, quoted } from './audit'
import { IDEMPOTENCY_WINDOW_MS } from './dispatch'
import { invalidState } from './drafts'
import { mailSendHooks } from './kind-hooks'
import { DEFAULT_MAX_ATTEMPTS, MAX_ATTEMPTS_LIMIT } from './kinds'
import { loadMessage } from './messages-repo'
import { parseOutreachContext, parseStringList } from './stored-json'

const ACTION_ROW_SQL = `SELECT id, kind, status, version, attempts, cap_day, failure_class, error_code,
  idem_first_used_at, from_address, to_json, subject, yc_slug, context_json, campaign_id,
  campaign_recipient_id, reply_to_inbound_id,
  (SELECT status FROM campaigns c WHERE c.id = messages.campaign_id) AS campaign_status
FROM messages WHERE id = ?1`

export const CANCEL_SQL = `UPDATE messages
SET status = 'canceled', canceled_at = ?2, next_attempt_at = NULL, version = version + 1, updated_at = ?2
WHERE id = ?1 AND status IN ('scheduled', 'queued')`

// Only a message that never held a reservation can be edited again: nothing can have been sent. The
// draft starts over, so a queued retry's used attempts do not cut the next send short (the key stays).
export const CANCEL_TO_DRAFT_SQL = `UPDATE messages
SET status = 'draft', scheduled_at = NULL, next_attempt_at = NULL, failure_class = NULL, error_code = NULL,
    last_error = NULL, attempts = 0, max_attempts = ?3, idem_first_used_at = NULL, version = version + 1,
    updated_at = ?2
WHERE id = ?1 AND status IN ('scheduled', 'queued') AND kind IN ('compose', 'reply') AND cap_day IS NULL`

// The retry condition, shared by the update and by the statements that run before it in its batch.
function retryable(id: string, version: string): string {
  return `id = ${id} AND version = ${version} AND status = 'failed' AND failure_class <> 'suppressed'
  AND attempts < ${MAX_ATTEMPTS_LIMIT}
  AND (kind <> 'campaign' OR EXISTS (SELECT 1 FROM campaigns c WHERE c.id = messages.campaign_id
                                     AND c.status IN ('scheduled', 'running', 'paused')))`
}

// A new key is a new send: it gives up the old reservation and reserves again, so today's cap and the
// cap-0 kill switch apply to it. The count stays the same, because the old send held the only slot.
export const RETRY_SQL = `UPDATE messages
SET status = 'queued', next_attempt_at = ?2, failed_at = NULL, max_attempts = MIN(${MAX_ATTEMPTS_LIMIT}, attempts + ?3),
    idem_generation = idem_generation + ?4,
    idem_first_used_at = CASE WHEN ?5 = 1 THEN NULL ELSE idem_first_used_at END,
    cap_day = CASE WHEN ?4 = 1 THEN NULL ELSE cap_day END,
    version = version + 1, updated_at = ?2
WHERE ${retryable('?1', '?6')}`

export const RETRY_RECIPIENT_SQL = `UPDATE campaign_recipients SET status = 'queued', last_error = NULL, updated_at = ?3
WHERE id = ?2 AND status = 'failed' AND EXISTS (SELECT 1 FROM messages WHERE ${retryable('?1', '?4')})`

const RETRYABLE_GUARD = `EXISTS (SELECT 1 FROM messages WHERE ${retryable('?', '?')})`

const ACTIVE_CAMPAIGN = ['scheduled', 'running', 'paused']
const DEFINITE_CLASSES: readonly FailureClass[] = ['invalid', 'config', 'rate_limited', 'quota']
// Failures decided before any provider call: the generation was not bumped, so the key may be in use.
const PRECHECK_CODES = ['sender_not_allowed', 'attachment_missing']

type ActionRow = {
  id: string
  kind: MessageKind
  status: string
  version: number
  attempts: number
  cap_day: string | null
  failure_class: FailureClass | null
  error_code: string | null
  idem_first_used_at: number | null
  from_address: string
  to_json: string
  subject: string
  yc_slug: string | null
  context_json: string | null
  campaign_id: string | null
  campaign_recipient_id: string | null
  reply_to_inbound_id: string | null
  campaign_status: string | null
}

export type RetryPlan = { bumpGeneration: boolean; resetFirstUse: boolean; mayDuplicate: boolean }

// 7.4 user retry: a key may be reused only while an earlier call with it might have been accepted and
// Resend still remembers it.
export function retryPlan(
  row: Pick<ActionRow, 'failure_class' | 'error_code' | 'idem_first_used_at' | 'cap_day'>,
  now: number,
): RetryPlan {
  // Resend holds another payload under this key, which may have been sent (7.4: retry with a warning).
  if (row.failure_class === 'conflict') {
    return { bumpGeneration: true, resetFirstUse: true, mayDuplicate: true }
  }
  const definite =
    row.failure_class !== null &&
    DEFINITE_CLASSES.includes(row.failure_class) &&
    !PRECHECK_CODES.includes(row.error_code ?? '')
  // The definite rejection already moved to a fresh generation that no call has used yet.
  if (definite) return { bumpGeneration: false, resetFirstUse: true, mayDuplicate: false }
  // Every call is made under a reservation that only a definite rejection (with a new key) gives back,
  // so without one no call with this key can have been accepted: a pre-check failure stamped it unused.
  if (row.cap_day === null) {
    return { bumpGeneration: false, resetFirstUse: true, mayDuplicate: false }
  }
  const firstUsedAt = row.idem_first_used_at
  if (firstUsedAt === null || now - firstUsedAt < IDEMPOTENCY_WINDOW_MS) {
    return { bumpGeneration: false, resetFirstUse: false, mayDuplicate: false }
  }
  return { bumpGeneration: true, resetFirstUse: true, mayDuplicate: true }
}

async function loadActionRow(db: D1Database, id: string): Promise<ActionRow> {
  const row = await db.prepare(ACTION_ROW_SQL).bind(id).first<ActionRow>()
  if (row === null) notFound('message')
  return row
}

async function loaded(db: D1Database, id: string): Promise<TMessage> {
  const message = await loadMessage(db, id)
  if (message === null) notFound('message')
  return message
}

function explainCancel(row: ActionRow, toDraft: boolean): never {
  if (row.status !== 'scheduled' && row.status !== 'queued') {
    invalidState(row.status, 'only scheduled or queued messages can be canceled')
  }
  if (toDraft && row.kind !== 'compose' && row.kind !== 'reply') {
    invalidState(
      row.status,
      'only composed messages and replies can go back to draft',
      'not_editable',
    )
  }
  if (toDraft && row.cap_day !== null) {
    invalidState(
      row.status,
      'this message may already have been sent, so it cannot go back to draft',
      'may_have_been_sent',
    )
  }
  invalidState(row.status, 'the message changed; reload it')
}

export async function cancelMessage(
  c: AppContext,
  id: string,
  toDraft: boolean,
): Promise<TMessage> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const row = await loadActionRow(db, id)
  const now = deps.clock.now()
  if (toDraft) {
    const result = await db
      .prepare(CANCEL_TO_DRAFT_SQL)
      .bind(id, now, DEFAULT_MAX_ATTEMPTS[row.kind])
      .run()
    if ((result.meta.changes ?? 0) === 0) explainCancel(await loadActionRow(db, id), true)
    return loaded(db, id)
  }
  // The acting user is the actor of the cancellation audit.
  const ctx: SendHookContext = {
    messageId: id,
    kind: row.kind,
    finalStatus: 'canceled',
    now,
    to: parseStringList(row.to_json),
    fromAddress: row.from_address,
    subject: row.subject,
    ycSlug: row.yc_slug,
    context: parseOutreachContext(row.context_json),
    campaignId: row.campaign_id,
    campaignRecipientId: row.campaign_recipient_id,
    replyToInboundId: row.reply_to_inbound_id,
    providerId: null,
    failureClass: null,
    lastError: null,
    createdBy: { id: user.id, email: user.email, name: user.name },
  }
  // Outreach and hunt have no cancel hooks (7.6), so only the mail kinds contribute statements.
  const hooks = mailSendHooks()
  const kindHooks =
    row.kind === 'outreach' || row.kind === 'hunt' ? [] : hooks[row.kind].onCanceled(ctx, db)
  const [canceled] = await db.batch([db.prepare(CANCEL_SQL).bind(id, now), ...kindHooks])
  if ((canceled.meta.changes ?? 0) === 0) explainCancel(await loadActionRow(db, id), false)
  return loaded(db, id)
}

export async function retryMessage(c: AppContext, id: string): Promise<TMessage> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const row = await loadActionRow(db, id)
  if (row.status !== 'failed') invalidState(row.status, 'only failed messages can be retried')
  if (row.failure_class === 'suppressed') {
    invalidState(
      row.status,
      'a recipient is suppressed; remove it and send a new message',
      'suppressed',
    )
  }
  if (row.attempts >= MAX_ATTEMPTS_LIMIT) {
    invalidState(row.status, 'this message has used every allowed attempt', 'attempts_limit')
  }
  if (row.kind === 'campaign' && !ACTIVE_CAMPAIGN.includes(row.campaign_status ?? '')) {
    invalidState(row.status, 'the campaign is no longer active', 'campaign_not_active')
  }
  const now = deps.clock.now()
  const plan = retryPlan(row, now)
  const recipients = parseStringList(row.to_json)
  // Audit and recipient run before the update, guarded by the same condition, so all or none apply.
  const statements = [
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'mail.retried',
        subjectType: 'message',
        subjectId: id,
        summary: `${displayName(user)} retried ${quoted(row.subject)} to ${describeRecipients(recipients)}${plan.mayDuplicate ? ' (may send a duplicate)' : ''}`,
        detail: { message_id: id, new_idempotency_key: plan.bumpGeneration },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      RETRYABLE_GUARD,
      [id, row.version],
    ),
  ]
  if (row.kind === 'campaign' && row.campaign_recipient_id !== null) {
    statements.push(
      db.prepare(RETRY_RECIPIENT_SQL).bind(id, row.campaign_recipient_id, now, row.version),
    )
  }
  statements.push(
    db
      .prepare(RETRY_SQL)
      .bind(
        id,
        now,
        DEFAULT_MAX_ATTEMPTS[row.kind],
        plan.bumpGeneration ? 1 : 0,
        plan.resetFirstUse ? 1 : 0,
        row.version,
      ),
  )
  const results = await db.batch(statements)
  if ((results[results.length - 1].meta.changes ?? 0) === 0) {
    invalidState(row.status, 'the message changed; reload it')
  }
  return loaded(db, id)
}
