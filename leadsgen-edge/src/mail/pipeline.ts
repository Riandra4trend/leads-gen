import type {
  CreateOutreachResult,
  FailureClass,
  MessageState,
  MessageStatus,
  NewOutreachMessage,
  SendHooks,
  SendPipeline,
} from '../contracts/mail'
import type { BaseDeps } from '../deps'
import { utcDay } from '../lib/time'
import {
  MESSAGE_LEASE_MS,
  MESSAGE_STATE_SQL,
  OUTREACH_ATTACH_RESUME_SQL,
  OUTREACH_BLOCKERS_SQL,
  OUTREACH_CREATE_CLAIMED_SQL,
  OUTREACH_CREATED_STATUS_SQL,
} from './claims'
import { createDispatcher } from './dispatch'
import { PRIORITY } from './kinds'
import { suppressedAmong } from './suppressions'

type Blockers = { in_progress: number; sent_today: number; daily_cap: number }

// Outreach and hunt messages are created already claimed and reserved by one guarded insert (7.5).
async function createClaimedOutreach(
  deps: BaseDeps,
  input: NewOutreachMessage,
  now: number,
): Promise<CreateOutreachResult> {
  const { db } = deps
  const day = utcDay(now)
  const leaseToken = deps.ids.newId('lease')
  const [, , status] = await db.batch([
    db
      .prepare(OUTREACH_CREATE_CLAIMED_SQL)
      .bind(
        input.messageId,
        input.kind,
        PRIORITY[input.kind],
        input.fromAddress,
        input.fromName,
        input.replyTo,
        JSON.stringify([input.to]),
        input.subject,
        input.body,
        input.ycSlug,
        input.huntRunId,
        JSON.stringify({ company_name: input.companyName, website: input.website }),
        now,
        leaseToken,
        now + MESSAGE_LEASE_MS,
        day,
        input.createdBy,
        deps.config.dailySendCapDefault,
      ),
    db.prepare(OUTREACH_ATTACH_RESUME_SQL).bind(input.messageId, input.resumeAttachmentId),
    db.prepare(OUTREACH_CREATED_STATUS_SQL).bind(input.messageId),
  ])
  if (status.results.length > 0) return { ok: true, messageId: input.messageId, leaseToken }

  const blockers = await db
    .prepare(OUTREACH_BLOCKERS_SQL)
    .bind(input.ycSlug, day, deps.config.dailySendCapDefault)
    .first<Blockers>()
  if (blockers !== null && blockers.in_progress === 1) return { ok: false, reason: 'in_progress' }
  if (blockers === null || blockers.sent_today + 1 > blockers.daily_cap) {
    return { ok: false, reason: 'cap_reached' }
  }
  return { ok: false, reason: 'outreach_limit_reached' }
}

async function messageState(db: D1Database, messageId: string): Promise<MessageState | null> {
  const row = await db.prepare(MESSAGE_STATE_SQL).bind(messageId).first<{
    status: MessageStatus
    failure_class: FailureClass | null
    last_error: string | null
    provider_id: string | null
  }>()
  if (row === null) return null
  return {
    status: row.status,
    failureClass: row.failure_class,
    lastError: row.last_error,
    providerId: row.provider_id,
  }
}

export function createSendPipeline(deps: BaseDeps, hooks: SendHooks): SendPipeline {
  return {
    createClaimedOutreach: (input, now) => createClaimedOutreach(deps, input, now),
    dispatchClaimed: createDispatcher(deps, hooks),
    messageState: (messageId) => messageState(deps.db, messageId),
    suppressedAmong: (addresses) => suppressedAmong(deps.db, addresses),
  }
}
