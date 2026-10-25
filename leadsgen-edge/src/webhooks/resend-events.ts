import { z } from 'zod'
import type { TDeliveryStatus } from '../contracts/api'
import type { Deps } from '../deps'
import { guardedAuditStatement } from '../lib/audit'
import { campaignAuditWhere } from '../mail/audit'
import { CAMPAIGN_PAUSE_SQL } from '../mail/campaigns-repo'
import { isUniqueViolation } from '../lib/d1'
import { isEmailAddress, normalizeAddress, parseAddress } from '../lib/email-address'
import { clip, messageIdOf } from '../inbound/parse'

// DESIGN 9.3, verbatim from the validated set.
export const WEBHOOK_EVENT_INSERT_SQL = `INSERT INTO webhook_events (svix_id, type, provider_id, status, received_at) VALUES (?1, ?2, ?3, ?4, ?5)`

export const WEBHOOK_DELIVERY_UPDATE_SQL = `UPDATE messages
SET delivery_status = ?2, delivery_detail = ?3, delivery_updated_at = ?4,
    provider_message_id = COALESCE(provider_message_id, ?5), updated_at = ?4
WHERE provider_id = ?1
  AND (CASE COALESCE(delivery_status, '')
         WHEN '' THEN 0 WHEN 'delayed' THEN 1 WHEN 'delivered' THEN 2 WHEN 'complained' THEN 4 ELSE 3 END) <= ?6`

export const WEBHOOK_MESSAGE_ID_SQL = `UPDATE messages SET provider_message_id = COALESCE(provider_message_id, ?2) WHERE provider_id = ?1`

export const SUPPRESSION_INSERT_SQL = `INSERT INTO suppressions (address, reason, detail, source_message_id, created_by, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT (address) DO NOTHING`

// Not design statements: the same updates keyed by our id, for a message found through its message_id
// tag before its provider id was stored (the send timed out but Resend accepted it).
const DELIVERY_UPDATE_BY_ID_SQL = WEBHOOK_DELIVERY_UPDATE_SQL.replace(
  'WHERE provider_id = ?1',
  'WHERE id = ?1',
)
const MESSAGE_ID_BY_ID_SQL = WEBHOOK_MESSAGE_ID_SQL.replace(
  'WHERE provider_id = ?1',
  'WHERE id = ?1',
)

// 8.5: a reply that arrived before email.sent joins the thread once Resend names the RFC Message-ID.
const BACKFILL_INBOUND_LINK_SQL = `UPDATE inbound_messages
SET linked_message_id = ?1, thread_key = COALESCE((SELECT thread_key FROM messages WHERE id = ?1), thread_key)
WHERE in_reply_to = ?2 AND linked_message_id IS NULL`

const WEBHOOK_SEEN_SQL = 'SELECT 1 AS seen FROM webhook_events WHERE svix_id = ?1'
const MESSAGE_COLUMNS = 'SELECT id, kind, campaign_id FROM messages'
const MESSAGE_ID_TAG = /^msg_[A-Za-z0-9_]{1,60}$/
const RECIPIENTS_MAX = 50
const DELIVERY_DETAIL_MAX = 1000
const SUPPRESSION_DETAIL_MAX = 500
const UNKNOWN_MESSAGE = 'webhook: unknown message'

// Delivery status only moves to the same or a higher rank, so events may arrive in any order (9.3).
export const DELIVERY_RANK: Readonly<Record<TDeliveryStatus, number>> = {
  delayed: 1,
  delivered: 2,
  bounced: 3,
  failed: 3,
  suppressed: 3,
  complained: 4,
}

const lenientString = (max: number) => z.string().max(max).optional().catch(undefined)

// Lenient: only `type` is required; a field of an unexpected shape is treated as absent.
export const webhookPayloadSchema = z.object({
  type: z
    .string()
    .min(1)
    .transform((type) => type.slice(0, 64)),
  data: z
    .object({
      email_id: lenientString(200),
      message_id: lenientString(998),
      to: z
        .union([z.string(), z.array(z.string())])
        .optional()
        .catch(undefined),
      tags: z.unknown().optional(),
      bounce: z
        .object({
          type: lenientString(64),
          subType: lenientString(64),
          message: lenientString(2000),
        })
        .optional()
        .catch(undefined),
      failed: z
        .object({ reason: lenientString(2000) })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
})

export type WebhookPayload = z.infer<typeof webhookPayloadSchema>
type EventData = NonNullable<WebhookPayload['data']>
export type WebhookStatus = 'processed' | 'ignored' | 'unmatched'
type MatchedMessage = { id: string; kind: string; campaign_id: string | null }
type Match = { message: MatchedMessage; by: 'provider_id' | 'tag' } | null
type SuppressionReason = 'bounce' | 'complaint' | 'provider'
type DeliveryChange = { status: TDeliveryStatus; detail: string | null }

const HANDLED_TYPES = new Set([
  'email.sent',
  'email.delivered',
  'email.delivery_delayed',
  'email.bounced',
  'email.complained',
  'email.failed',
  'email.suppressed',
])

// The message_id tag, sent as an array of {name, value} or as an object map.
export function messageIdTag(tags: unknown): string | null {
  let value: unknown = null
  if (Array.isArray(tags)) {
    const tag = tags.find(
      (entry): entry is { name: unknown; value: unknown } =>
        entry !== null &&
        typeof entry === 'object' &&
        (entry as { name?: unknown }).name === 'message_id',
    )
    value = tag?.value ?? null
  } else if (tags !== null && typeof tags === 'object') {
    value = (tags as Record<string, unknown>).message_id ?? null
  }
  return typeof value === 'string' && MESSAGE_ID_TAG.test(value) ? value : null
}

function recipientsOf(to: EventData['to']): string[] {
  const entries = to === undefined ? [] : Array.isArray(to) ? to : [to]
  const addresses = new Set<string>()
  for (const entry of entries.slice(0, RECIPIENTS_MAX)) {
    const parsed = parseAddress(entry)
    const address = parsed === null ? null : normalizeAddress(parsed.address)
    if (address !== null && address.length <= 254 && isEmailAddress(address)) addresses.add(address)
  }
  return [...addresses]
}

function bounceDetail(data: EventData): string {
  const bounce = data.bounce ?? {}
  const kind = [bounce.type, bounce.subType].filter((part) => part !== undefined && part !== '')
  const text = [kind.join('/'), bounce.message].filter((part) => part !== undefined && part !== '')
  return clip(text.join(': ') || 'bounced', DELIVERY_DETAIL_MAX)
}

function deliveryChange(type: string, data: EventData): DeliveryChange | null {
  switch (type) {
    case 'email.delivered':
      return { status: 'delivered', detail: null }
    case 'email.delivery_delayed':
      return { status: 'delayed', detail: null }
    case 'email.bounced':
      return { status: 'bounced', detail: bounceDetail(data) }
    case 'email.complained':
      return { status: 'complained', detail: 'The recipient marked the message as spam.' }
    case 'email.failed':
      return {
        status: 'failed',
        detail: clip(data.failed?.reason || 'provider reported failure', DELIVERY_DETAIL_MAX),
      }
    case 'email.suppressed':
      return { status: 'suppressed', detail: 'Resend did not deliver to a suppressed address.' }
    default:
      return null
  }
}

function suppressionReason(type: string, data: EventData): SuppressionReason | null {
  if (type === 'email.bounced') return data.bounce?.type === 'Permanent' ? 'bounce' : null
  if (type === 'email.complained') return 'complaint'
  if (type === 'email.suppressed') return 'provider'
  return null
}

const SUPPRESSION_TEXT: Record<SuppressionReason, { detail: string; summary: string }> = {
  bounce: { detail: '', summary: 'bounced permanently' },
  complaint: { detail: 'complaint reported through Resend', summary: 'marked a message as spam' },
  provider: { detail: 'suppressed by Resend', summary: 'is suppressed at Resend' },
}

function suppressionStatements(
  deps: Deps,
  reason: SuppressionReason,
  recipients: readonly string[],
  context: { data: EventData; match: Match; now: number },
): D1PreparedStatement[] {
  const { db } = deps
  const text = SUPPRESSION_TEXT[reason]
  const base = reason === 'bounce' ? bounceDetail(context.data) : text.detail
  const detail = clip(
    context.match === null ? `${UNKNOWN_MESSAGE}; ${base}` : base,
    SUPPRESSION_DETAIL_MAX,
  )
  const source = context.match?.message.id ?? null
  // The audit runs first and only while the address is not suppressed yet: in the sequential batch
  // that is exactly when the ON CONFLICT DO NOTHING insert after it adds the row.
  return recipients.flatMap((address) => [
    guardedAuditStatement(
      db,
      {
        at: context.now,
        actor: { type: 'webhook' },
        action: 'settings.suppression_added',
        subjectType: 'suppression',
        subjectId: address,
        summary: `${address} ${text.summary}; it is now suppressed`,
        detail: { reason, source_message_id: source },
      },
      'NOT EXISTS (SELECT 1 FROM suppressions WHERE address = ?)',
      [address],
    ),
    db.prepare(SUPPRESSION_INSERT_SQL).bind(address, reason, detail, source, null, context.now),
  ])
}

// 7.8 complaint brake: a complaint about a campaign message pauses that campaign. The audit checks
// campaign_pause's precondition just before it runs, so it is written only when the pause happens.
function complaintBrake(deps: Deps, campaignId: string, now: number): D1PreparedStatement[] {
  const { db } = deps
  return [
    campaignAuditWhere(
      db,
      {
        at: now,
        actor: { type: 'webhook' },
        action: 'campaign.auto_paused',
        campaignId,
        summaryBefore: 'Campaign "',
        summaryAfter: '" paused automatically: a recipient marked a message as spam',
        detail: { reason: 'complaint' },
      },
      "c.status IN ('running', 'scheduled')",
      [],
    ),
    db.prepare(CAMPAIGN_PAUSE_SQL).bind(campaignId, 'complaint', now),
  ]
}

// The effects of one event (9.4). Every one is idempotent on its own, and they all commit together
// with the webhook_events row, so a retried delivery is either fully applied or not at all.
export function planEffects(
  deps: Deps,
  event: WebhookPayload,
  match: Match,
  now: number,
): { status: WebhookStatus; statements: D1PreparedStatement[] } {
  const { db } = deps
  const { type } = event
  const data: EventData = event.data ?? {}
  if (!HANDLED_TYPES.has(type)) return { status: 'ignored', statements: [] }
  const statements: D1PreparedStatement[] = []
  const rfcMessageId = messageIdOf(data.message_id ?? null)
  const key =
    match === null ? null : match.by === 'provider_id' ? (data.email_id ?? '') : match.message.id
  if (match !== null && key !== null) {
    const byProvider = match.by === 'provider_id'
    if (type === 'email.sent') {
      if (rfcMessageId !== null) {
        statements.push(
          db
            .prepare(byProvider ? WEBHOOK_MESSAGE_ID_SQL : MESSAGE_ID_BY_ID_SQL)
            .bind(key, rfcMessageId),
          db.prepare(BACKFILL_INBOUND_LINK_SQL).bind(match.message.id, rfcMessageId),
        )
      }
    } else {
      const change = deliveryChange(type, data)
      if (change !== null) {
        statements.push(
          db
            .prepare(byProvider ? WEBHOOK_DELIVERY_UPDATE_SQL : DELIVERY_UPDATE_BY_ID_SQL)
            .bind(
              key,
              change.status,
              change.detail,
              now,
              rfcMessageId,
              DELIVERY_RANK[change.status],
            ),
        )
      }
    }
  }
  const reason = suppressionReason(type, data)
  if (reason !== null) {
    // A hard bounce anywhere hurts the shared domain, so suppressions apply even to unknown messages.
    statements.push(
      ...suppressionStatements(deps, reason, recipientsOf(data.to), { data, match, now }),
    )
  }
  if (
    type === 'email.complained' &&
    match?.message.kind === 'campaign' &&
    match.message.campaign_id
  ) {
    statements.push(...complaintBrake(deps, match.message.campaign_id, now))
  }
  return { status: match === null ? 'unmatched' : 'processed', statements }
}

// Dedupe by svix-id in the same batch as the effects (9.3). Returns 'duplicate' when another delivery of
// this event was (or is being) applied.
export async function applyWebhook(
  deps: Deps,
  svixId: string,
  event: WebhookPayload,
): Promise<WebhookStatus | 'duplicate'> {
  const { db } = deps
  const now = deps.clock.now()
  const emailId = event.data?.email_id ?? null
  const tagId = messageIdTag(event.data?.tags)
  const [seen, byProvider, byTag] = await db.batch([
    db.prepare(WEBHOOK_SEEN_SQL).bind(svixId),
    db.prepare(`${MESSAGE_COLUMNS} WHERE provider_id = ?1 LIMIT 1`).bind(emailId ?? ''),
    db.prepare(`${MESSAGE_COLUMNS} WHERE id = ?1`).bind(tagId ?? ''),
  ])
  if (seen.results.length > 0) return 'duplicate'
  const providerMatch = byProvider.results[0] as MatchedMessage | undefined
  const tagMatch = byTag.results[0] as MatchedMessage | undefined
  const match: Match =
    emailId !== null && providerMatch !== undefined
      ? { message: providerMatch, by: 'provider_id' }
      : tagMatch !== undefined
        ? { message: tagMatch, by: 'tag' }
        : null
  const plan = planEffects(deps, event, match, now)
  try {
    await db.batch([
      db.prepare(WEBHOOK_EVENT_INSERT_SQL).bind(svixId, event.type, emailId, plan.status, now),
      ...plan.statements,
    ])
  } catch (error) {
    // A concurrent delivery inserted the event first: its batch applied the effects, this one rolled back.
    if (isUniqueViolation(error)) return 'duplicate'
    throw error
  }
  return plan.status
}
