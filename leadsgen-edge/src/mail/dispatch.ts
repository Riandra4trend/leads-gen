import type {
  DispatchOptions,
  FailureClass,
  MessageKind,
  OutboundEmail,
  ProviderResult,
  SendHookContext,
  SendHooks,
  SendOutcome,
} from '../contracts/mail'
import type { BaseDeps } from '../deps'
import { CPU_UNITS, type Budget } from '../lib/budget'
import { domainOf, formatFrom, isAllowedSender } from '../lib/email-address'
import { errorMessage } from '../lib/errors'
import { HOUR_MS, isoFromMs, MINUTE_MS, nextUtcMidnight, utcDay } from '../lib/time'
import type { ProviderHealth } from '../scheduler/heartbeat'
import {
  ATTACHMENT_CREATED_AT_SQL,
  finalizeFailedStatement,
  finalizeRequeueStatement,
  finalizeSentStatement,
  LOAD_ATTACHMENTS_SQL,
  LOAD_CLAIMED_SQL,
  LOAD_PAUSE_SQL,
  MARK_ATTEMPT_SQL,
  MESSAGE_STATE_SQL,
  RESERVE_QUOTA_SQL,
  revertInlineClaimStatement,
  SUPPRESSED_FOR_MESSAGE_SQL,
} from './claims'
import { decideProviderResult, retryDelayMs, withAttemptLimit, type QueuedReason } from './classify'
import {
  healthChangeFor,
  isPaused,
  providerHealthStatements,
  type ProviderState,
} from './provider-health'
import { parseOutreachContext, parseStringList, parseStringRecord } from './stored-json'

export const SEND_COST = { storage: 2, fetches: 1, sends: 1, cpu: CPU_UNITS.send } as const
// Resend keeps idempotency keys for 24 h; past 23 h a retry could no longer be deduplicated.
export const IDEMPOTENCY_WINDOW_MS = 23 * HOUR_MS
// KV can take up to a minute to show a new key in other locations, so a young upload gets a grace period.
export const ATTACHMENT_PROPAGATION_MS = 5 * MINUTE_MS
const ATTACHMENT_RETRY_MS = MINUTE_MS
const LAST_ERROR_MAX = 2000
const POSTPONED = 'The send was postponed because this run had no budget left.'

type ClaimedMessage = {
  id: string
  kind: MessageKind
  from_address: string
  from_name: string | null
  reply_to: string | null
  to_json: string
  cc_json: string
  bcc_json: string
  subject: string
  body_text: string
  headers_json: string
  yc_slug: string | null
  context_json: string | null
  campaign_id: string | null
  campaign_recipient_id: string | null
  reply_to_inbound_id: string | null
  attempts: number
  max_attempts: number
  idem_generation: number
  idem_first_used_at: number | null
  cap_day: string | null
  created_by: string | null
  created_by_email: string | null
  created_by_name: string | null
}

type AttachmentRow = { id: string; kv_key: string; filename: string }
type PauseRow = { mail_paused_until: number | null; provider_health: ProviderHealth }
type StateRow = {
  status: string
  failure_class: FailureClass | null
  last_error: string | null
  provider_id: string | null
  next_attempt_at: number | null
}

type Requeue = {
  nextAttemptAt: number
  reason: QueuedReason | 'daily_cap'
  uncounted: boolean
  bumpGeneration: boolean
  release: boolean
  failureClass: FailureClass | null
  errorCode: string
  lastError: string
}

type Failure = {
  failureClass: FailureClass
  errorCode: string
  lastError: string
  bumpGeneration: boolean
  release: boolean
}

type AttachmentRead =
  | { ok: true; attachments: OutboundEmail['attachments'] }
  | { ok: false; problem: 'budget' }
  | { ok: false; problem: 'missing'; filename: string; young: boolean }

function tagValue(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, '_')
}

function outboundEmail(
  row: ClaimedMessage,
  attachments: OutboundEmail['attachments'],
): OutboundEmail {
  return {
    from: formatFrom(row.from_name, row.from_address),
    to: parseStringList(row.to_json),
    cc: parseStringList(row.cc_json),
    bcc: parseStringList(row.bcc_json),
    replyTo: row.reply_to,
    subject: row.subject,
    text: row.body_text,
    headers: parseStringRecord(row.headers_json),
    attachments,
    tags: [
      { name: 'app', value: 'leadsgen' },
      { name: 'message_id', value: tagValue(row.id) },
      { name: 'kind', value: row.kind },
    ],
  }
}

function recipientDomains(row: ClaimedMessage): string[] {
  const recipients = [
    ...parseStringList(row.to_json),
    ...parseStringList(row.cc_json),
    ...parseStringList(row.bcc_json),
  ]
  return [...new Set(recipients.map(domainOf))]
}

export type Dispatcher = (
  messageId: string,
  leaseToken: string,
  budget: Budget,
  options?: DispatchOptions,
) => Promise<SendOutcome>

// dispatchClaimed (7.6): batch 1, pre-checks, attachments, one provider call, one finalize batch.
export function createDispatcher(deps: BaseDeps, hooks: SendHooks): Dispatcher {
  const { db, log } = deps
  // Memoized per invocation: campaign messages usually share their attachments.
  const attachmentContent = new Map<string, string>()

  function hookContext(
    row: ClaimedMessage,
    finalStatus: SendHookContext['finalStatus'],
    now: number,
    outcome: Pick<SendHookContext, 'providerId' | 'failureClass' | 'lastError'>,
  ): SendHookContext {
    return {
      messageId: row.id,
      kind: row.kind,
      finalStatus,
      now,
      to: parseStringList(row.to_json),
      fromAddress: row.from_address,
      subject: row.subject,
      ycSlug: row.yc_slug,
      context: parseOutreachContext(row.context_json),
      campaignId: row.campaign_id,
      campaignRecipientId: row.campaign_recipient_id,
      replyToInboundId: row.reply_to_inbound_id,
      ...outcome,
      createdBy:
        row.created_by !== null && row.created_by_email !== null
          ? { id: row.created_by, email: row.created_by_email, name: row.created_by_name }
          : null,
    }
  }

  async function commit(messageId: string, statements: D1PreparedStatement[], step: string) {
    const [finalize] = await db.batch(statements)
    if ((finalize.meta.changes ?? 0) === 0) {
      log.warn('send.lease_lost', { message_id: messageId, step })
    }
  }

  async function requeue(
    row: ClaimedMessage,
    leaseToken: string,
    now: number,
    plan: Requeue,
    extra: D1PreparedStatement[] = [],
  ): Promise<SendOutcome> {
    const lastError = plan.lastError.slice(0, LAST_ERROR_MAX)
    const finalize = finalizeRequeueStatement(db, {
      id: row.id,
      leaseToken,
      nextAttemptAt: plan.nextAttemptAt,
      uncounted: plan.uncounted,
      bumpGeneration: plan.bumpGeneration,
      release: plan.release,
      failureClass: plan.failureClass,
      errorCode: plan.errorCode,
      lastError,
      now,
    })
    await commit(row.id, [finalize, ...extra], 'requeue')
    log.info('send.requeued', {
      message_id: row.id,
      kind: row.kind,
      attempt: row.attempts,
      failure_class: plan.failureClass,
      error_code: plan.errorCode,
      next_attempt_at: isoFromMs(plan.nextAttemptAt),
    })
    return {
      state: 'queued',
      messageId: row.id,
      reason: plan.reason,
      nextAttemptAt: plan.nextAttemptAt,
      detail: lastError,
    }
  }

  async function fail(
    row: ClaimedMessage,
    leaseToken: string,
    now: number,
    failure: Failure,
    extra: D1PreparedStatement[] = [],
  ): Promise<SendOutcome> {
    const lastError = failure.lastError.slice(0, LAST_ERROR_MAX)
    const ctx = hookContext(row, 'failed', now, {
      providerId: null,
      failureClass: failure.failureClass,
      lastError,
    })
    const finalize = finalizeFailedStatement(db, {
      id: row.id,
      leaseToken,
      now,
      bumpGeneration: failure.bumpGeneration,
      release: failure.release,
      failureClass: failure.failureClass,
      errorCode: failure.errorCode,
      lastError,
    })
    await commit(row.id, [finalize, ...hooks[row.kind].onFailed(ctx, db), ...extra], 'fail')
    log.warn('send.failed', {
      message_id: row.id,
      kind: row.kind,
      attempt: row.attempts,
      failure_class: failure.failureClass,
      error_code: failure.errorCode,
      recipient_domains: recipientDomains(row),
    })
    return {
      state: 'failed',
      messageId: row.id,
      failureClass: failure.failureClass,
      detail: lastError,
    }
  }

  async function markSent(
    row: ClaimedMessage,
    leaseToken: string,
    now: number,
    providerId: string,
    extra: D1PreparedStatement[],
  ): Promise<SendOutcome> {
    const ctx = hookContext(row, 'sent', now, { providerId, failureClass: null, lastError: null })
    const finalize = finalizeSentStatement(db, { id: row.id, leaseToken, providerId, now })
    await commit(row.id, [finalize, ...hooks[row.kind].onSent(ctx, db), ...extra], 'sent')
    return { state: 'sent', messageId: row.id, providerId }
  }

  async function currentOutcome(messageId: string, now: number): Promise<SendOutcome> {
    const row = await db.prepare(MESSAGE_STATE_SQL).bind(messageId).first<StateRow>()
    if (row?.status === 'sent' && row.provider_id !== null) {
      return { state: 'sent', messageId, providerId: row.provider_id }
    }
    if (row?.status === 'failed') {
      return {
        state: 'failed',
        messageId,
        failureClass: row.failure_class ?? 'unknown',
        detail: row.last_error ?? 'The message failed.',
      }
    }
    return {
      state: 'queued',
      messageId,
      reason: 'retry_scheduled',
      nextAttemptAt: row?.next_attempt_at ?? now,
      detail: 'Another attempt now owns this message.',
    }
  }

  async function readAttachments(
    rows: AttachmentRow[],
    budget: Budget,
    now: number,
  ): Promise<AttachmentRead> {
    const attachments: OutboundEmail['attachments'] = []
    for (const attachment of rows) {
      let content = attachmentContent.get(attachment.kv_key)
      if (content === undefined) {
        if (!budget.take('storage')) return { ok: false, problem: 'budget' }
        const stored = await deps.files.get(attachment.kv_key, 'text')
        if (stored === null) {
          const created = await db
            .prepare(ATTACHMENT_CREATED_AT_SQL)
            .bind(attachment.id)
            .first<{ created_at: number }>()
          const young = created !== null && now - created.created_at < ATTACHMENT_PROPAGATION_MS
          return { ok: false, problem: 'missing', filename: attachment.filename, young }
        }
        content = stored
        attachmentContent.set(attachment.kv_key, content)
      }
      attachments.push({ filename: attachment.filename, contentBase64: content })
    }
    return { ok: true, attachments }
  }

  async function callProvider(row: ClaimedMessage, email: OutboundEmail): Promise<ProviderResult> {
    log.info('send.attempt', {
      message_id: row.id,
      kind: row.kind,
      attempt: row.attempts,
      idem_generation: row.idem_generation,
      recipient_domains: recipientDomains(row),
    })
    try {
      return await deps.mailer.send(email, `${row.id}:g${row.idem_generation}`)
    } catch (error) {
      return {
        kind: 'unknown',
        reason: 'network',
        httpStatus: null,
        message: `the mail provider call failed: ${errorMessage(error)}`,
      }
    }
  }

  async function postpone(
    messageId: string,
    leaseToken: string,
    now: number,
  ): Promise<SendOutcome> {
    await db.batch([
      finalizeRequeueStatement(db, {
        id: messageId,
        leaseToken,
        nextAttemptAt: now,
        uncounted: true,
        bumpGeneration: false,
        release: false,
        failureClass: null,
        errorCode: 'postponed',
        lastError: POSTPONED,
        now,
      }),
    ])
    return {
      state: 'queued',
      messageId,
      reason: 'retry_scheduled',
      nextAttemptAt: now,
      detail: POSTPONED,
    }
  }

  return async function dispatchClaimed(messageId, leaseToken, budget, options = {}) {
    const startedAt = deps.clock.now()
    // Nothing is reserved or sent yet, so the claim simply goes back for the next tick.
    if (!budget.takeAll(SEND_COST)) return postpone(messageId, leaseToken, startedAt)

    const day = utcDay(startedAt)
    // load_claimed runs first so the row shows the state from before this attempt's reservation.
    const [claimed, reserve, , attachmentRows, suppressed, pauseRows] = await db.batch([
      db.prepare(LOAD_CLAIMED_SQL).bind(messageId, leaseToken),
      db
        .prepare(RESERVE_QUOTA_SQL)
        .bind(messageId, leaseToken, day, startedAt, deps.config.dailySendCapDefault),
      db.prepare(MARK_ATTEMPT_SQL).bind(messageId, leaseToken, startedAt),
      db.prepare(LOAD_ATTACHMENTS_SQL).bind(messageId),
      db.prepare(SUPPRESSED_FOR_MESSAGE_SQL).bind(messageId),
      db.prepare(LOAD_PAUSE_SQL),
    ])
    const row = claimed.results[0] as ClaimedMessage | undefined
    if (row === undefined) {
      log.warn('send.lease_lost', { message_id: messageId, step: 'load' })
      return currentOutcome(messageId, startedAt)
    }
    const reservedNow = (reserve.meta.changes ?? 0) === 1
    const holdsReservation = reservedNow || row.cap_day !== null
    // True when this attempt opened the idempotency window of the current generation.
    const stampedNow = row.idem_first_used_at === null && holdsReservation
    const firstUsedAt = row.idem_first_used_at ?? (holdsReservation ? startedAt : null)
    const pause = pauseRows.results[0] as PauseRow | undefined
    const provider: ProviderState = {
      mailPausedUntil: pause?.mail_paused_until ?? null,
      providerHealth: pause?.provider_health ?? 'ok',
    }
    // Pre-check outcomes made no provider call: they give back what this attempt took and nothing else.
    const precheckFailure = (failure: Omit<Failure, 'bumpGeneration' | 'release'>) =>
      fail(row, leaseToken, startedAt, { ...failure, bumpGeneration: false, release: reservedNow })
    const untriedRequeue = (plan: Omit<Requeue, 'uncounted' | 'bumpGeneration' | 'release'>) =>
      requeue(row, leaseToken, startedAt, {
        ...plan,
        uncounted: true,
        bumpGeneration: stampedNow,
        release: reservedNow,
      })

    if (row.attempts > row.max_attempts) {
      return precheckFailure({
        failureClass: 'unknown',
        errorCode: 'attempts_exhausted',
        lastError: `Gave up after ${row.max_attempts} attempts without a confirmation from Resend.`,
      })
    }
    // Reviewed outreach still tries once during a pause and reports the provider error (7.13).
    if (row.kind !== 'outreach' && isPaused(provider, startedAt)) {
      const pausedUntil = provider.mailPausedUntil ?? startedAt
      return untriedRequeue({
        nextAttemptAt:
          startedAt +
          retryDelayMs('paused', row.attempts, startedAt, deps.random, pausedUntil - startedAt),
        reason: 'mail_paused',
        failureClass: provider.providerHealth === 'quota_exhausted' ? 'quota' : 'config',
        errorCode: 'mail_paused',
        lastError: `Sending is paused until ${isoFromMs(pausedUntil)}.`,
      })
    }
    if (!isAllowedSender(row.from_address, deps.config.senderDomains)) {
      return precheckFailure({
        failureClass: 'invalid',
        errorCode: 'sender_not_allowed',
        lastError: `${row.from_address || 'The sender'} is not an allowed sender address.`,
      })
    }
    const suppressedAddresses = (suppressed.results as { address: string }[]).map((r) => r.address)
    if (suppressedAddresses.length > 0) {
      return precheckFailure({
        failureClass: 'suppressed',
        errorCode: 'suppressed_recipient',
        lastError: `Suppressed recipients: ${suppressedAddresses.join(', ')}`,
      })
    }
    if (firstUsedAt !== null && startedAt - firstUsedAt > IDEMPOTENCY_WINDOW_MS) {
      return precheckFailure({
        failureClass: 'expired',
        errorCode: 'unknown_outcome_expired',
        lastError:
          'Resend never confirmed this message within 23 hours; check the Resend dashboard before resending',
      })
    }
    if (!holdsReservation) {
      log.warn('quota.cap_reached', { day, message_id: row.id, kind: row.kind })
      if (options.revertOnCap !== undefined) {
        await db.batch([
          revertInlineClaimStatement(db, {
            id: row.id,
            leaseToken,
            status: options.revertOnCap,
            now: startedAt,
          }),
        ])
        return { state: 'cap_reached', messageId: row.id, resetsAt: nextUtcMidnight(startedAt) }
      }
      return untriedRequeue({
        nextAttemptAt:
          startedAt + retryDelayMs('daily_cap', row.attempts, startedAt, deps.random, null),
        reason: 'daily_cap',
        failureClass: null,
        errorCode: 'daily_cap',
        lastError: 'The daily send cap is reached; sending resumes after 00:00 UTC.',
      })
    }

    const read = await readAttachments(attachmentRows.results as AttachmentRow[], budget, startedAt)
    if (!read.ok) {
      if (read.problem === 'budget') {
        return untriedRequeue({
          nextAttemptAt: startedAt,
          reason: 'retry_scheduled',
          failureClass: null,
          errorCode: 'postponed',
          lastError: POSTPONED,
        })
      }
      if (read.young) {
        return untriedRequeue({
          nextAttemptAt: startedAt + ATTACHMENT_RETRY_MS,
          reason: 'retry_scheduled',
          failureClass: null,
          errorCode: 'attachment_pending',
          lastError: `The attachment ${read.filename} is not readable yet; retrying shortly.`,
        })
      }
      return precheckFailure({
        failureClass: 'invalid',
        errorCode: 'attachment_missing',
        lastError: `The attachment ${read.filename} is missing from storage.`,
      })
    }

    const result = await callProvider(row, outboundEmail(row, read.attachments))
    const finishedAt = deps.clock.now()
    const change = healthChangeFor(result, finishedAt, provider)
    const health =
      change === null ? [] : providerHealthStatements(db, change, provider, finishedAt, log)
    const decision = withAttemptLimit(
      decideProviderResult(result, row.kind),
      row.attempts,
      row.max_attempts,
    )
    const providerMessage = result.kind === 'accepted' ? '' : result.message

    switch (decision.action) {
      case 'sent': {
        const outcome = await markSent(row, leaseToken, finishedAt, decision.providerId, health)
        log.info('send.accepted', {
          message_id: row.id,
          kind: row.kind,
          attempt: row.attempts,
          idem_generation: row.idem_generation,
          duration_ms: finishedAt - startedAt,
          quota_daily: result.kind === 'accepted' ? result.quota.daily : null,
          quota_monthly: result.kind === 'accepted' ? result.quota.monthly : null,
        })
        return outcome
      }
      case 'requeue': {
        const retryAfter = result.kind === 'rejected' ? result.retryAfterMs : null
        const delay = retryDelayMs(
          decision.retry,
          row.attempts,
          finishedAt,
          deps.random,
          retryAfter,
        )
        return requeue(
          row,
          leaseToken,
          finishedAt,
          {
            nextAttemptAt: finishedAt + delay,
            reason: decision.reason,
            uncounted: !decision.countAttempt,
            bumpGeneration: decision.bumpGeneration,
            release: decision.release,
            failureClass: decision.failureClass,
            errorCode: decision.errorCode,
            lastError: providerMessage,
          },
          health,
        )
      }
      case 'fail': {
        const lastError =
          decision.errorCode === 'attempts_exhausted'
            ? `No confirmation from Resend after ${row.attempts} attempts (last: ${providerMessage})`
            : providerMessage
        return fail(
          row,
          leaseToken,
          finishedAt,
          {
            failureClass: decision.failureClass,
            errorCode: decision.errorCode,
            lastError,
            bumpGeneration: decision.bumpGeneration,
            release: decision.release,
          },
          health,
        )
      }
    }
  }
}
