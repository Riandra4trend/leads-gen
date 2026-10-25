import type {
  TAttachmentMeta,
  TDeliveryStatus,
  TFailureClass,
  TMessage,
  TMessageKind,
  TMessageStatus,
  TMessageSummary,
  TThreadItem,
} from '../contracts/api'
import { formatFrom } from '../lib/email-address'
import { isoFromMs } from '../lib/time'
import { userRef } from './api-helpers'
import { parseStringList, parseStringRecord } from './stored-json'

const SNIPPET_LENGTH = 160
export const THREAD_LIMIT = 20

const SUMMARY_COLUMNS = `m.id, m.kind, m.status, m.delivery_status, m.from_address, m.from_name, m.to_json,
  json_array_length(m.cc_json) AS cc_count, json_array_length(m.bcc_json) AS bcc_count, m.subject,
  substr(m.body_text, 1, 400) AS body_head,
  (SELECT COUNT(*) FROM message_attachments ma WHERE ma.message_id = m.id) AS attachment_count,
  m.scheduled_at, m.next_attempt_at, m.sent_at, m.failed_at, m.attempts, m.failure_class, m.error_code,
  m.last_error, m.campaign_id, c.name AS campaign_name, m.yc_slug, m.created_by,
  u.email AS created_by_email, u.name AS created_by_name, m.created_at, m.updated_at, m.version`

const MESSAGE_FROM = `FROM messages m
LEFT JOIN campaigns c ON c.id = m.campaign_id
LEFT JOIN users u ON u.id = m.created_by`

export const SELECT_SUMMARY = `SELECT ${SUMMARY_COLUMNS} ${MESSAGE_FROM}`

const SELECT_DETAIL = `SELECT ${SUMMARY_COLUMNS}, m.cc_json, m.bcc_json, m.reply_to, m.body_text, m.headers_json,
  m.thread_key, m.reply_to_inbound_id, m.max_attempts, m.provider_id, m.delivery_detail,
  m.delivery_updated_at, m.canceled_at
${MESSAGE_FROM}
WHERE m.id = ?1`

const SELECT_MESSAGE_ATTACHMENTS = `SELECT a.id, a.filename, a.content_type, a.size_bytes
FROM message_attachments ma JOIN attachments a ON a.id = ma.attachment_id
WHERE ma.message_id = ?1
ORDER BY ma.position`

const SELECT_THREAD = `SELECT type, id, at, from_address, from_name, subject, status FROM (
  SELECT 'outbound' AS type, id, COALESCE(sent_at, created_at) AS at, from_address, from_name, subject, status
  FROM messages WHERE thread_key = (SELECT thread_key FROM messages WHERE id = ?1)
  UNION ALL
  SELECT 'inbound', id, received_at, COALESCE(from_address, envelope_from), from_name, subject, NULL
  FROM inbound_messages WHERE thread_key = (SELECT thread_key FROM messages WHERE id = ?1)
)
ORDER BY at DESC, id DESC
LIMIT ${THREAD_LIMIT}`

export const INSERT_DRAFT_SQL = `INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to,
  to_json, cc_json, bcc_json, subject, body_text, headers_json, thread_key, reply_to_inbound_id, max_attempts,
  created_by, created_at, updated_at)
VALUES (?1, ?2, 'draft', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?17)`

export const INSERT_ATTACHMENT_LINKS_SQL = `INSERT INTO message_attachments (message_id, attachment_id, position)
SELECT ?1, value, key FROM json_each(?2)
WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'draft' AND version = ?3)`

export const DELETE_ATTACHMENT_LINKS_SQL = `DELETE FROM message_attachments
WHERE message_id = ?1 AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'draft' AND version = ?2)`

export const SENDABLE_ATTACHMENTS_SQL = `SELECT id, size_bytes FROM attachments
WHERE purpose IN ('outbound', 'resume') AND id IN (SELECT value FROM json_each(?1))`

export type SummaryRow = {
  id: string
  kind: TMessageKind
  status: TMessageStatus
  delivery_status: TDeliveryStatus | null
  from_address: string
  from_name: string | null
  to_json: string
  cc_count: number
  bcc_count: number
  subject: string
  body_head: string
  attachment_count: number
  scheduled_at: number | null
  next_attempt_at: number | null
  sent_at: number | null
  failed_at: number | null
  attempts: number
  failure_class: TFailureClass | null
  error_code: string | null
  last_error: string | null
  campaign_id: string | null
  campaign_name: string | null
  yc_slug: string | null
  created_by: string | null
  created_by_email: string | null
  created_by_name: string | null
  created_at: number
  updated_at: number
  version: number
}

type DetailRow = SummaryRow & {
  cc_json: string
  bcc_json: string
  reply_to: string | null
  body_text: string
  headers_json: string
  thread_key: string | null
  reply_to_inbound_id: string | null
  max_attempts: number
  provider_id: string | null
  delivery_detail: string | null
  delivery_updated_at: number | null
  canceled_at: number | null
}

export type ThreadRow = {
  type: 'inbound' | 'outbound'
  id: string
  at: number
  from_address: string | null
  from_name: string | null
  subject: string
  status: TMessageStatus | null
}

export function snippetOf(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, SNIPPET_LENGTH)
}

export function toMessageSummary(row: SummaryRow): TMessageSummary {
  return {
    id: row.id,
    kind: row.kind,
    status: row.status,
    delivery_status: row.delivery_status,
    from_address: row.from_address,
    from_name: row.from_name,
    to: parseStringList(row.to_json),
    cc_count: row.cc_count,
    bcc_count: row.bcc_count,
    subject: row.subject,
    snippet: snippetOf(row.body_head),
    attachment_count: row.attachment_count,
    scheduled_at: isoFromMs(row.scheduled_at),
    next_attempt_at: isoFromMs(row.next_attempt_at),
    sent_at: isoFromMs(row.sent_at),
    failed_at: isoFromMs(row.failed_at),
    attempts: row.attempts,
    failure_class: row.failure_class,
    error_code: row.error_code,
    last_error: row.last_error,
    campaign:
      row.campaign_id === null ? null : { id: row.campaign_id, name: row.campaign_name ?? '' },
    yc_slug: row.yc_slug,
    created_by: userRef(row.created_by, row.created_by_email, row.created_by_name),
    created_at: isoFromMs(row.created_at),
    updated_at: isoFromMs(row.updated_at),
    version: row.version,
  }
}

export function toThreadItem(row: ThreadRow): TThreadItem {
  return {
    type: row.type,
    id: row.id,
    at: isoFromMs(row.at),
    from: row.from_address ? formatFrom(row.from_name, row.from_address) : null,
    subject: row.subject,
    status: row.status,
  }
}

export async function loadMessage(db: D1Database, id: string): Promise<TMessage | null> {
  const [detail, attachments, thread] = await db.batch([
    db.prepare(SELECT_DETAIL).bind(id),
    db.prepare(SELECT_MESSAGE_ATTACHMENTS).bind(id),
    db.prepare(SELECT_THREAD).bind(id),
  ])
  const row = detail.results[0] as DetailRow | undefined
  if (row === undefined) return null
  const headers = parseStringRecord(row.headers_json)
  return {
    ...toMessageSummary(row),
    cc: parseStringList(row.cc_json),
    bcc: parseStringList(row.bcc_json),
    reply_to: row.reply_to,
    body_text: row.body_text,
    attachments: attachments.results as TAttachmentMeta[],
    in_reply_to: headers['In-Reply-To'] ?? null,
    references: headers.References ?? null,
    thread_key: row.thread_key,
    reply_to_inbound_id: row.reply_to_inbound_id,
    max_attempts: row.max_attempts,
    provider_id: row.provider_id,
    delivery_detail: row.delivery_detail,
    delivery_updated_at: isoFromMs(row.delivery_updated_at),
    canceled_at: isoFromMs(row.canceled_at),
    thread: (thread.results as ThreadRow[]).reverse().map(toThreadItem),
  }
}

export type DraftRecord = {
  id: string
  kind: 'compose' | 'reply'
  priority: number
  fromAddress: string
  fromName: string | null
  replyTo: string | null
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  bodyText: string
  headers: Record<string, string>
  threadKey: string
  replyToInboundId: string | null
  maxAttempts: number
  attachmentIds: string[]
  createdBy: string
  now: number
}

export function insertDraftStatements(db: D1Database, draft: DraftRecord): D1PreparedStatement[] {
  const statements = [
    db
      .prepare(INSERT_DRAFT_SQL)
      .bind(
        draft.id,
        draft.kind,
        draft.priority,
        draft.fromAddress,
        draft.fromName,
        draft.replyTo,
        JSON.stringify(draft.to),
        JSON.stringify(draft.cc),
        JSON.stringify(draft.bcc),
        draft.subject,
        draft.bodyText,
        JSON.stringify(draft.headers),
        draft.threadKey,
        draft.replyToInboundId,
        draft.maxAttempts,
        draft.createdBy,
        draft.now,
      ),
  ]
  if (draft.attachmentIds.length > 0) {
    statements.push(
      db
        .prepare(INSERT_ATTACHMENT_LINKS_SQL)
        .bind(draft.id, JSON.stringify(draft.attachmentIds), 1),
    )
  }
  return statements
}
