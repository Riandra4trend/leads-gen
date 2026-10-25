import type { Deps } from '../deps'
import { auditStatement } from '../lib/audit'
import { errorMessage } from '../lib/errors'
import { KV_INBOUND_CEILING, kvReserveStatement } from '../lib/kv-budget'
import { utcDay } from '../lib/time'
import {
  clip,
  INBOUND_LIMITS,
  type HeaderFields,
  type ParsedAttachment,
  type ParsedBody,
} from './parse'

// DESIGN 8.1, verbatim from the validated set: a redelivery (same Message-ID to the same address) is a no-op.
export const INBOUND_INSERT_HEADERS_SQL = `INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, from_address, from_name,
  reply_to, to_json, cc_json, subject, date_header, message_id_header, in_reply_to, references_json,
  thread_key, auth_results, raw_size, parse_status, forward_status)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 'pending')
ON CONFLICT DO NOTHING`

// The stored row in both cases: the new one, or the one an earlier delivery of the same mail created.
const STORED_ROW_SQL = `SELECT id FROM inbound_messages
WHERE id = ?1 OR (message_id_header = ?2 AND envelope_to = ?3)
LIMIT 1`

const FORWARD_STATUS_SQL = `UPDATE inbound_messages SET forward_status = ?2, forward_error = ?3 WHERE id = ?1`

// A redelivery only upgrades the stored status: Gmail got the earlier copy whatever happens now.
const FORWARDED_AGAIN_SQL = `UPDATE inbound_messages SET forward_status = 'forwarded', forward_error = NULL
WHERE id = ?1 AND forward_status <> 'forwarded'`

// 8.5: a reply to one of our messages joins that message's thread; the direct parent wins.
const LINK_OUTBOUND_SQL = `UPDATE inbound_messages
SET (linked_message_id, thread_key) = (
  SELECT m.id, COALESCE(m.thread_key, inbound_messages.thread_key) FROM messages m
  WHERE m.provider_message_id IN (SELECT value FROM json_each(?2))
  ORDER BY m.provider_message_id = ?3 DESC, m.created_at DESC
  LIMIT 1
)
WHERE id = ?1 AND linked_message_id IS NULL
  AND EXISTS (SELECT 1 FROM messages WHERE provider_message_id IN (SELECT value FROM json_each(?2)))`

const PARSED_SQL = `UPDATE inbound_messages
SET text_body = ?2, html_body = ?3, text_truncated = ?4, html_omitted = ?5, attachment_count = ?6,
    parse_status = 'parsed', parse_error = NULL
WHERE id = ?1`

const PARSE_FAILED_SQL = `UPDATE inbound_messages SET parse_status = 'failed', parse_error = ?2 WHERE id = ?1`

const INSERT_BLOBS_SQL = `INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at)
SELECT json_extract(value, '$.id'), json_extract(value, '$.kv_key'), 'inbound', 'raw',
  json_extract(value, '$.filename'), json_extract(value, '$.content_type'), json_extract(value, '$.size_bytes'), ?1
FROM json_each(?2)`

const INSERT_INBOUND_ATTACHMENTS_SQL = `INSERT INTO inbound_attachments (inbound_id, position, filename, content_type, size_bytes,
  content_id, disposition, attachment_id, not_stored_reason)
SELECT ?1, json_extract(value, '$.position'), json_extract(value, '$.filename'),
  json_extract(value, '$.content_type'), json_extract(value, '$.size_bytes'), json_extract(value, '$.content_id'),
  json_extract(value, '$.disposition'), json_extract(value, '$.attachment_id'),
  json_extract(value, '$.not_stored_reason')
FROM json_each(?2)`

// 8.4: at most 10 files of at most 2 MiB go to KV, under a TTL inside the inbound KV budget.
export const INBOUND_ATTACHMENTS_STORED_MAX = 10
export const INBOUND_ATTACHMENT_MAX_BYTES = 2 * 1024 * 1024
export const INBOUND_BLOB_TTL_SECONDS = 90 * 86_400
// Metadata rows beyond the stored ten; anything further only counts in attachment_count.
const INBOUND_ATTACHMENT_ROWS_MAX = 50

export type ForwardStatus = 'forwarded' | 'failed' | 'not_configured' | 'not_forwardable'
export type ForwardResult = { status: ForwardStatus; error: string | null }
export type StoredRow = { id: string; duplicate: boolean }

type NotStoredReason = 'too_large' | 'count_limit' | 'kv_budget' | 'kv_error'

export function inboundKvKey(inboundId: string, position: number): string {
  return `in/${inboundId}/${position}`
}

// 8.1 step 3: the headers-only copy. Null when D1 could not store it.
export async function storeHeaders(
  deps: Deps,
  row: { id: string; now: number; fields: HeaderFields; threadKey: string; rawSize: number },
  parseStatus: 'pending' | 'headers_only',
): Promise<StoredRow | null> {
  const { db } = deps
  const { fields } = row
  try {
    const [inserted, stored] = await db.batch([
      db
        .prepare(INBOUND_INSERT_HEADERS_SQL)
        .bind(
          row.id,
          row.now,
          fields.envelopeFrom,
          fields.envelopeTo,
          fields.fromAddress,
          fields.fromName,
          fields.replyTo,
          JSON.stringify(fields.to),
          JSON.stringify(fields.cc),
          fields.subject,
          fields.dateHeader,
          fields.messageId,
          fields.inReplyTo,
          JSON.stringify(fields.references),
          clip(row.threadKey, INBOUND_LIMITS.idHeader),
          fields.authResults,
          row.rawSize,
          parseStatus,
        ),
      db.prepare(STORED_ROW_SQL).bind(row.id, fields.messageId, fields.envelopeTo),
    ])
    const id = (stored.results[0] as { id: string } | undefined)?.id
    if (id === undefined) return null
    return { id, duplicate: (inserted.meta.changes ?? 0) === 0 }
  } catch (error) {
    deps.log.error('inbound.store_failed', { inbound_id: row.id, to: fields.envelopeTo, error })
    return null
  }
}

function forwardSuffix(forward: ForwardResult, forwardTo: string | null): string {
  switch (forward.status) {
    case 'forwarded':
      return forwardTo === null
        ? ' (forwarded)'
        : ` (forwarded to ${forwardTo.slice(forwardTo.indexOf('@') + 1)})`
    case 'failed':
      return ` was stored but not forwarded: ${forward.error ?? 'unknown error'}`
    case 'not_configured':
      return ' (forwarding is not configured)'
    case 'not_forwardable':
      return ' (the message could not be forwarded)'
  }
}

// 8.1 step 5 for a stored row: the forward outcome, the outbound thread link and the Activity entry.
export async function recordForward(
  deps: Deps,
  stored: StoredRow,
  forward: ForwardResult,
  info: { fields: HeaderFields; rawSize: number; threadingIds: string[]; now: number },
): Promise<void> {
  const { db } = deps
  if (stored.duplicate) {
    if (forward.status === 'forwarded') await db.prepare(FORWARDED_AGAIN_SQL).bind(stored.id).run()
    return
  }
  const { fields } = info
  const statements = [db.prepare(FORWARD_STATUS_SQL).bind(stored.id, forward.status, forward.error)]
  if (info.threadingIds.length > 0) {
    statements.push(
      db
        .prepare(LINK_OUTBOUND_SQL)
        .bind(stored.id, JSON.stringify(info.threadingIds), fields.inReplyTo ?? ''),
    )
  }
  const sender = fields.fromAddress ?? fields.envelopeFrom
  statements.push(
    auditStatement(db, {
      at: info.now,
      actor: { type: 'system' },
      action: forward.status === 'failed' ? 'inbox.forward_failed' : 'inbox.received',
      subjectType: 'inbound',
      subjectId: stored.id,
      summary: `Mail from ${sender} to ${fields.envelopeTo}${forwardSuffix(forward, deps.config.inboundForwardTo)}`,
      detail: {
        inbound_id: stored.id,
        forward_status: forward.status,
        raw_size: info.rawSize,
      },
    }),
  )
  await db.batch(statements)
}

type AttachmentPlan = {
  position: number
  attachment: ParsedAttachment
  reason: NotStoredReason | null
}

// KV objects are written before the D1 batch: if the batch fails, the orphans expire on their own.
async function storeBlobs(
  deps: Deps,
  inboundId: string,
  attachments: readonly ParsedAttachment[],
  now: number,
): Promise<{ blobs: object[]; rows: object[] }> {
  const plans: AttachmentPlan[] = attachments
    .slice(0, INBOUND_ATTACHMENT_ROWS_MAX)
    .map((attachment, position) => ({
      position,
      attachment,
      reason:
        position >= INBOUND_ATTACHMENTS_STORED_MAX
          ? 'count_limit'
          : attachment.content.byteLength > INBOUND_ATTACHMENT_MAX_BYTES
            ? 'too_large'
            : null,
    }))
  const eligible = plans.filter((plan) => plan.reason === null)
  if (eligible.length > 0) {
    const day = utcDay(now)
    const slots = await deps.db.batch(
      eligible.map(() => kvReserveStatement(deps.db, day, 'kv_writes', KV_INBOUND_CEILING)),
    )
    eligible.forEach((plan, index) => {
      if (slots[index].results.length === 0) plan.reason = 'kv_budget'
    })
  }
  const blobs: object[] = []
  const rows: object[] = []
  for (const plan of plans) {
    const { attachment, position } = plan
    let attachmentId: string | null = null
    if (plan.reason === null) {
      const key = inboundKvKey(inboundId, position)
      try {
        await deps.files.put(key, attachment.content, {
          expirationTtl: INBOUND_BLOB_TTL_SECONDS,
          metadata: {
            filename: attachment.filename.replace(/[^\x20-\x7e]/g, '_'),
            content_type: attachment.contentType,
            size_bytes: attachment.content.byteLength,
          },
        })
        attachmentId = deps.ids.newId('att')
        blobs.push({
          id: attachmentId,
          kv_key: key,
          filename: attachment.filename,
          content_type: attachment.contentType,
          size_bytes: attachment.content.byteLength,
        })
      } catch (error) {
        plan.reason = 'kv_error'
        deps.log.error('inbound.attachment_store_failed', {
          inbound_id: inboundId,
          position,
          error,
        })
      }
    }
    rows.push({
      position,
      filename: attachment.filename,
      content_type: attachment.contentType,
      size_bytes: attachment.content.byteLength,
      content_id: attachment.contentId,
      disposition: attachment.disposition,
      attachment_id: attachmentId,
      not_stored_reason: plan.reason,
    })
  }
  return { blobs, rows }
}

// 8.1 step 6: bodies and attachments in one batch.
export async function storeParsed(
  deps: Deps,
  inboundId: string,
  body: ParsedBody,
  attachmentCount: number,
  now: number,
): Promise<void> {
  const { db } = deps
  const { blobs, rows } = await storeBlobs(deps, inboundId, body.attachments, now)
  const statements = [
    db
      .prepare(PARSED_SQL)
      .bind(
        inboundId,
        body.textBody,
        body.htmlBody,
        body.textTruncated ? 1 : 0,
        body.htmlOmitted ? 1 : 0,
        attachmentCount,
      ),
  ]
  if (blobs.length > 0)
    statements.push(db.prepare(INSERT_BLOBS_SQL).bind(now, JSON.stringify(blobs)))
  if (rows.length > 0) {
    statements.push(
      db.prepare(INSERT_INBOUND_ATTACHMENTS_SQL).bind(inboundId, JSON.stringify(rows)),
    )
  }
  await db.batch(statements)
}

export async function markParseFailed(
  deps: Deps,
  inboundId: string,
  error: unknown,
): Promise<void> {
  try {
    await deps.db
      .prepare(PARSE_FAILED_SQL)
      .bind(
        inboundId,
        clip(errorMessage(error) || 'the message could not be parsed', INBOUND_LIMITS.error),
      )
      .run()
  } catch (failure) {
    deps.log.error('inbound.parse_status_failed', { inbound_id: inboundId, error: failure })
  }
}
