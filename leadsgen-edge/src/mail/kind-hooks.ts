import type { KindHooks, SendHookContext, SendHooks } from '../contracts/mail'
import type { AuditAction } from '../lib/audit'
import { displayName } from './api-helpers'
import { actorFor, auditIfMessage, describeRecipients, quoted } from './audit'

// Every statement repeats the finalize guard, so a finalize that lost its lease makes them all no-ops.
export const HOOK_RECIPIENT_SENT_SQL = `UPDATE campaign_recipients SET status = 'sent', last_error = NULL, updated_at = ?3
WHERE id = ?2 AND status = 'queued'
  AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'sent' AND updated_at = ?3)`

export const HOOK_RECIPIENT_FAILED_SQL = `UPDATE campaign_recipients SET status = 'failed', last_error = ?4, updated_at = ?3
WHERE id = ?2 AND status = 'queued'
  AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'failed' AND updated_at = ?3)`

export const HOOK_RECIPIENT_SUPPRESSED_SQL = `UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'suppressed', updated_at = ?3
WHERE id = ?2 AND status = 'queued'
  AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'failed' AND updated_at = ?3)`

export const HOOK_RECIPIENT_CANCELED_SQL = `UPDATE campaign_recipients SET status = 'canceled', updated_at = ?3
WHERE id = ?2 AND status = 'queued'
  AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'canceled' AND updated_at = ?3)`

export const HOOK_INBOUND_REPLIED_SQL = `UPDATE inbound_messages SET replied_at = ?3
WHERE id = ?2
  AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'sent' AND updated_at = ?3)`

export const HOOK_CAMPAIGN_TEST_SENT_SQL = `UPDATE campaigns SET test_sent_at = ?3
WHERE id = ?2
  AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'sent' AND updated_at = ?3)`

const RECIPIENT_ERROR_MAX = 1000
const SUMMARY_REASON_MAX = 200

function who(ctx: SendHookContext): string {
  return ctx.createdBy === null ? 'The scheduler' : displayName(ctx.createdBy)
}

function messageAudit(
  ctx: SendHookContext,
  db: D1Database,
  action: AuditAction,
  summary: string,
  extra: { subjectType?: 'message' | 'campaign'; subjectId?: string } = {},
): D1PreparedStatement {
  return auditIfMessage(
    db,
    {
      at: ctx.now,
      actor: actorFor(ctx.createdBy),
      action,
      subjectType: extra.subjectType ?? 'message',
      subjectId: extra.subjectId ?? ctx.messageId,
      summary,
      detail: {
        message_id: ctx.messageId,
        kind: ctx.kind,
        recipients: ctx.to.length,
        provider_id: ctx.providerId,
        failure_class: ctx.failureClass,
      },
    },
    { messageId: ctx.messageId, status: ctx.finalStatus, updatedAt: ctx.now },
  )
}

function sentAudit(ctx: SendHookContext, db: D1Database): D1PreparedStatement {
  return messageAudit(
    ctx,
    db,
    'mail.sent',
    `${who(ctx)} sent ${quoted(ctx.subject)} to ${describeRecipients(ctx.to)} from ${ctx.fromAddress}`,
  )
}

function failedAudit(ctx: SendHookContext, db: D1Database): D1PreparedStatement {
  const reason = (ctx.lastError ?? ctx.failureClass ?? 'unknown error').slice(0, SUMMARY_REASON_MAX)
  return messageAudit(
    ctx,
    db,
    'mail.failed',
    `${quoted(ctx.subject)} to ${describeRecipients(ctx.to)} failed: ${reason}`,
  )
}

function canceledAudit(ctx: SendHookContext, db: D1Database): D1PreparedStatement {
  return messageAudit(
    ctx,
    db,
    'mail.canceled',
    `${who(ctx)} canceled ${quoted(ctx.subject)} to ${describeRecipients(ctx.to)}`,
  )
}

const composeHooks: KindHooks = {
  onSent: (ctx, db) => [sentAudit(ctx, db)],
  onFailed: (ctx, db) => [failedAudit(ctx, db)],
  onCanceled: (ctx, db) => [canceledAudit(ctx, db)],
}

const replyHooks: KindHooks = {
  onSent: (ctx, db) => {
    const statements = [sentAudit(ctx, db)]
    if (ctx.replyToInboundId !== null) {
      statements.push(
        db.prepare(HOOK_INBOUND_REPLIED_SQL).bind(ctx.messageId, ctx.replyToInboundId, ctx.now),
      )
    }
    return statements
  },
  onFailed: (ctx, db) => [failedAudit(ctx, db)],
  onCanceled: (ctx, db) => [canceledAudit(ctx, db)],
}

const testHooks: KindHooks = {
  onSent: (ctx, db) => {
    const statements: D1PreparedStatement[] = []
    if (ctx.campaignId !== null) {
      statements.push(
        db.prepare(HOOK_CAMPAIGN_TEST_SENT_SQL).bind(ctx.messageId, ctx.campaignId, ctx.now),
      )
    }
    statements.push(
      messageAudit(
        ctx,
        db,
        'campaign.test_sent',
        `${who(ctx)} sent a test of ${quoted(ctx.subject)} to ${describeRecipients(ctx.to)}`,
        ctx.campaignId === null ? {} : { subjectType: 'campaign', subjectId: ctx.campaignId },
      ),
    )
    return statements
  },
  onFailed: (ctx, db) => [failedAudit(ctx, db)],
  onCanceled: () => [],
}

// Individual campaign sends are not audited; the recipient row mirrors its message instead.
const campaignHooks: KindHooks = {
  onSent: (ctx, db) =>
    ctx.campaignRecipientId === null
      ? []
      : [db.prepare(HOOK_RECIPIENT_SENT_SQL).bind(ctx.messageId, ctx.campaignRecipientId, ctx.now)],
  onFailed: (ctx, db) => {
    if (ctx.campaignRecipientId === null) return []
    if (ctx.failureClass === 'suppressed') {
      return [
        db
          .prepare(HOOK_RECIPIENT_SUPPRESSED_SQL)
          .bind(ctx.messageId, ctx.campaignRecipientId, ctx.now),
      ]
    }
    const lastError = (ctx.lastError ?? 'sending failed').slice(0, RECIPIENT_ERROR_MAX)
    return [
      db
        .prepare(HOOK_RECIPIENT_FAILED_SQL)
        .bind(ctx.messageId, ctx.campaignRecipientId, ctx.now, lastError),
    ]
  },
  onCanceled: (ctx, db) =>
    ctx.campaignRecipientId === null
      ? []
      : [
          db
            .prepare(HOOK_RECIPIENT_CANCELED_SQL)
            .bind(ctx.messageId, ctx.campaignRecipientId, ctx.now),
        ],
}

export function mailSendHooks(): Pick<SendHooks, 'compose' | 'reply' | 'campaign' | 'test'> {
  return { compose: composeHooks, reply: replyHooks, campaign: campaignHooks, test: testHooks }
}
