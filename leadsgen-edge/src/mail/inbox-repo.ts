import type { TInbound, TInboundAttachment, TInboundSummary } from '../contracts/api'
import { isoFromMs } from '../lib/time'
import { snippetOf, THREAD_LIMIT, toThreadItem, type ThreadRow } from './messages-repo'
import { parseStringList } from './stored-json'

const SUMMARY_COLUMNS = `i.id, i.received_at, i.envelope_from, i.envelope_to, i.from_address, i.from_name, i.subject,
  substr(i.text_body, 1, 400) AS body_head, i.is_read, i.archived_at, i.replied_at, i.attachment_count,
  i.parse_status, i.forward_status, i.thread_key`

export const SELECT_INBOUND_SUMMARY = `SELECT ${SUMMARY_COLUMNS} FROM inbound_messages i`

const SELECT_INBOUND_DETAIL = `SELECT ${SUMMARY_COLUMNS}, i.to_json, i.cc_json, i.reply_to, i.date_header,
  i.message_id_header, i.in_reply_to, i.references_json, i.auth_results, i.text_body, i.html_body,
  i.text_truncated, i.html_omitted, i.raw_size, i.parse_error, i.forward_error
FROM inbound_messages i
WHERE i.id = ?1`

const SELECT_INBOUND_ATTACHMENTS = `SELECT position, filename, content_type, size_bytes, content_id, disposition,
  attachment_id, not_stored_reason
FROM inbound_attachments WHERE inbound_id = ?1
ORDER BY position`

const SELECT_INBOUND_THREAD = `SELECT type, id, at, from_address, from_name, subject, status FROM (
  SELECT 'outbound' AS type, id, COALESCE(sent_at, created_at) AS at, from_address, from_name, subject, status
  FROM messages WHERE thread_key = (SELECT thread_key FROM inbound_messages WHERE id = ?1)
  UNION ALL
  SELECT 'inbound', id, received_at, COALESCE(from_address, envelope_from), from_name, subject, NULL
  FROM inbound_messages WHERE thread_key = (SELECT thread_key FROM inbound_messages WHERE id = ?1)
)
ORDER BY at DESC, id DESC
LIMIT ${THREAD_LIMIT}`

export type InboundSummaryRow = {
  id: string
  received_at: number
  envelope_from: string
  envelope_to: string
  from_address: string | null
  from_name: string | null
  subject: string
  body_head: string | null
  is_read: number
  archived_at: number | null
  replied_at: number | null
  attachment_count: number
  parse_status: TInboundSummary['parse_status']
  forward_status: TInboundSummary['forward_status']
  thread_key: string
}

type InboundDetailRow = InboundSummaryRow & {
  to_json: string
  cc_json: string
  reply_to: string | null
  date_header: string | null
  message_id_header: string | null
  in_reply_to: string | null
  references_json: string
  auth_results: string | null
  text_body: string | null
  html_body: string | null
  text_truncated: number
  html_omitted: number
  raw_size: number
  parse_error: string | null
  forward_error: string | null
}

type AttachmentRow = Omit<TInboundAttachment, 'stored'> & { attachment_id: string | null }

export function toInboundSummary(row: InboundSummaryRow): TInboundSummary {
  return {
    id: row.id,
    received_at: isoFromMs(row.received_at),
    envelope_from: row.envelope_from,
    envelope_to: row.envelope_to,
    from_address: row.from_address,
    from_name: row.from_name,
    subject: row.subject,
    snippet: snippetOf(row.body_head ?? ''),
    is_read: row.is_read === 1,
    archived: row.archived_at !== null,
    replied: row.replied_at !== null,
    attachment_count: row.attachment_count,
    parse_status: row.parse_status,
    forward_status: row.forward_status,
    thread_key: row.thread_key,
  }
}

function toInboundAttachment(row: AttachmentRow): TInboundAttachment {
  return {
    position: row.position,
    filename: row.filename,
    content_type: row.content_type,
    size_bytes: row.size_bytes,
    content_id: row.content_id,
    disposition: row.disposition,
    stored: row.attachment_id !== null,
    not_stored_reason: row.not_stored_reason,
  }
}

export async function loadInboundSummary(
  db: D1Database,
  id: string,
): Promise<TInboundSummary | null> {
  const row = await db
    .prepare(`${SELECT_INBOUND_SUMMARY} WHERE i.id = ?1`)
    .bind(id)
    .first<InboundSummaryRow>()
  return row === null ? null : toInboundSummary(row)
}

// html_body stays an untrusted string inside JSON; the browser sanitizes it (11.8).
export async function loadInbound(db: D1Database, id: string): Promise<TInbound | null> {
  const [detail, attachments, thread] = await db.batch([
    db.prepare(SELECT_INBOUND_DETAIL).bind(id),
    db.prepare(SELECT_INBOUND_ATTACHMENTS).bind(id),
    db.prepare(SELECT_INBOUND_THREAD).bind(id),
  ])
  const row = detail.results[0] as InboundDetailRow | undefined
  if (row === undefined) return null
  return {
    ...toInboundSummary(row),
    to: parseStringList(row.to_json),
    cc: parseStringList(row.cc_json),
    reply_to: row.reply_to,
    date_header: row.date_header,
    message_id_header: row.message_id_header,
    in_reply_to: row.in_reply_to,
    references: parseStringList(row.references_json),
    auth_results: row.auth_results,
    text_body: row.text_body,
    html_body: row.html_body,
    text_truncated: row.text_truncated === 1,
    html_omitted: row.html_omitted === 1,
    raw_size: row.raw_size,
    parse_error: row.parse_error,
    forward_error: row.forward_error,
    attachments: (attachments.results as AttachmentRow[]).map(toInboundAttachment),
    thread: (thread.results as ThreadRow[]).reverse().map(toThreadItem),
  }
}
