import { z } from 'zod'
import type { TInboundSummary } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import { normalizeAddress, parseAddress } from '../lib/email-address'
import { created, downloadHeaders, methodGuard, ok, readJson, readQuery } from '../lib/http'
import { pageMeta, pageRequest, type Paginated } from '../lib/pagination'
import { requireUser } from '../security/gate'
import {
  blankAsAbsent,
  likePattern,
  notFound,
  pageQuery,
  pathParam,
  searchQuery,
} from './api-helpers'
import {
  loadInbound,
  loadInboundSummary,
  SELECT_INBOUND_SUMMARY,
  toInboundSummary,
  type InboundSummaryRow,
} from './inbox-repo'
import { DEFAULT_MAX_ATTEMPTS, PRIORITY } from './kinds'
import { insertDraftStatements, loadMessage } from './messages-repo'
import { replySchema } from './schemas'
import { buildReplyDraft, type InboundForReply, type ReplyIdentity } from './threading'

const INBOUND_FOR_REPLY_SQL = `SELECT id, envelope_to, envelope_from, from_address, from_name, reply_to, to_json,
  cc_json, subject, date_header, received_at, message_id_header, references_json, thread_key, text_body
FROM inbound_messages WHERE id = ?1`

const REPLY_IDENTITIES_SQL = `SELECT address, display_name, signature, is_default FROM identities`

const INBOUND_ATTACHMENT_SQL = `SELECT ia.filename, ia.content_type, a.kv_key
FROM inbound_attachments ia LEFT JOIN attachments a ON a.id = ia.attachment_id
WHERE ia.inbound_id = ?1 AND ia.position = ?2`

const INBOX_VIEWS = ['inbox', 'unread', 'archived', 'all'] as const

const VIEW_CONDITIONS: Record<(typeof INBOX_VIEWS)[number], string | null> = {
  inbox: 'i.archived_at IS NULL',
  unread: 'i.is_read = 0 AND i.archived_at IS NULL',
  archived: 'i.archived_at IS NOT NULL',
  all: null,
}

const inboxListQuerySchema = z.object({
  view: z.preprocess(blankAsAbsent, z.enum(INBOX_VIEWS).default('inbox')),
  to: z.preprocess(blankAsAbsent, z.string().max(320).optional()),
  q: searchQuery,
  ...pageQuery,
})

const inboxPatchSchema = z.object({
  is_read: z.boolean().optional(),
  archived: z.boolean().optional(),
})

type IdentityRow = Omit<ReplyIdentity, 'is_default'> & { is_default: number }

function profileSender(senderSet: boolean, senderDisplay: string) {
  if (!senderSet) return null
  const parsed = parseAddress(senderDisplay)
  return parsed === null ? null : { address: normalizeAddress(parsed.address), name: parsed.name }
}

// GET /api/mail/inbox (6.2.12): newest first, the tie broken by id.
async function listInbox(c: AppContext): Promise<Response> {
  const query = readQuery(c, inboxListQuerySchema, 'api')
  const request = pageRequest(query.page, query.per_page)
  const conditions: string[] = []
  const params: (string | number)[] = []
  const view = VIEW_CONDITIONS[query.view]
  if (view !== null) conditions.push(view)
  if (query.to !== undefined) {
    conditions.push('i.envelope_to = ?')
    params.push(normalizeAddress(query.to))
  }
  const pattern = likePattern(query.q)
  if (pattern !== null) {
    conditions.push(
      "(i.subject LIKE ? ESCAPE '\\' OR i.from_address LIKE ? ESCAPE '\\' OR i.from_name LIKE ? ESCAPE '\\' OR i.envelope_to LIKE ? ESCAPE '\\')",
    )
    params.push(pattern, pattern, pattern, pattern)
  }
  const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`
  const db = c.var.deps.db
  const [total, page] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM inbound_messages i ${where}`).bind(...params),
    db
      .prepare(
        `${SELECT_INBOUND_SUMMARY} ${where} ORDER BY i.received_at DESC, i.id DESC LIMIT ? OFFSET ?`,
      )
      .bind(...params, request.perPage, request.offset),
  ])
  const body: Paginated<TInboundSummary> = {
    data: (page.results as InboundSummaryRow[]).map(toInboundSummary),
    pagination: pageMeta(request, (total.results[0] as { total: number } | undefined)?.total ?? 0),
  }
  return ok(c, body)
}

async function getInbound(c: AppContext): Promise<Response> {
  const inbound = await loadInbound(c.var.deps.db, pathParam(c, 'id'))
  if (inbound === null) notFound('inbound message')
  return ok(c, inbound)
}

async function patchInbound(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const id = pathParam(c, 'id')
  const input = await readJson(c, inboxPatchSchema, { mode: 'api' })
  const { db, clock } = c.var.deps
  const sets: string[] = []
  const params: (string | number | null)[] = []
  if (input.is_read !== undefined) {
    sets.push('is_read = ?', 'read_by = ?')
    params.push(input.is_read ? 1 : 0, input.is_read ? user.id : null)
  }
  if (input.archived !== undefined) {
    sets.push('archived_at = CASE WHEN ? = 1 THEN COALESCE(archived_at, ?) ELSE NULL END')
    params.push(input.archived ? 1 : 0, clock.now())
  }
  if (sets.length > 0) {
    const result = await db
      .prepare(`UPDATE inbound_messages SET ${sets.join(', ')} WHERE id = ?`)
      .bind(...params, id)
      .run()
    if ((result.meta.changes ?? 0) === 0) notFound('inbound message')
  }
  const summary = await loadInboundSummary(db, id)
  if (summary === null) notFound('inbound message')
  return ok(c, summary)
}

// Raw bytes as a download, never rendered: the content type is the sender's claim, kept for display.
async function downloadAttachment(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const position = pathParam(c, 'position')
  if (!/^\d{1,4}$/.test(position)) notFound('attachment')
  const { db, files } = c.var.deps
  const row = await db
    .prepare(INBOUND_ATTACHMENT_SQL)
    .bind(id, Number(position))
    .first<{ filename: string; content_type: string; kv_key: string | null }>()
  if (row === null || row.kv_key === null) notFound('attachment')
  const content = await files.get(row.kv_key, 'stream')
  if (content === null) notFound('attachment')
  return new Response(content, {
    status: 200,
    headers: {
      ...downloadHeaders(row.filename, 'application/octet-stream'),
      'X-Attachment-Content-Type': row.content_type,
    },
  })
}

// POST /api/mail/inbox/:id/reply creates a threaded reply draft (8.5).
async function createReplyDraft(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const inboundId = pathParam(c, 'id')
  const input = await readJson(c, replySchema, { mode: 'api' })
  const { deps } = c.var
  const { db } = deps
  const [inboundRows, identityRows] = await db.batch([
    db.prepare(INBOUND_FOR_REPLY_SQL).bind(inboundId),
    db.prepare(REPLY_IDENTITIES_SQL),
  ])
  const inbound = inboundRows.results[0] as InboundForReply | undefined
  if (inbound === undefined) notFound('inbound message')
  const core = await deps.leads.settingsCore()
  const draft = buildReplyDraft(inbound, input.mode, {
    identities: (identityRows.results as IdentityRow[]).map((row) => ({
      ...row,
      is_default: row.is_default === 1,
    })),
    profileSender: profileSender(core.senderSet, core.senderDisplay),
    senderDomains: deps.config.senderDomains,
  })
  const id = deps.ids.newId('msg')
  await db.batch(
    insertDraftStatements(db, {
      id,
      kind: 'reply',
      priority: PRIORITY.reply,
      fromAddress: draft.fromAddress,
      fromName: draft.fromName,
      replyTo: null,
      to: draft.to,
      cc: draft.cc,
      bcc: [],
      subject: draft.subject,
      bodyText: draft.bodyText,
      headers: draft.headers,
      threadKey: draft.threadKey,
      replyToInboundId: draft.replyToInboundId,
      maxAttempts: DEFAULT_MAX_ATTEMPTS.reply,
      attachmentIds: [],
      createdBy: user.id,
      now: deps.clock.now(),
    }),
  )
  const message = await loadMessage(db, id)
  if (message === null) notFound('message')
  return created(c, message)
}

export function registerInboxRoutes(router: AppHono): void {
  router.get('/api/mail/inbox', listInbox)
  methodGuard(router, '/api/mail/inbox', ['GET'])
  router.get('/api/mail/inbox/:id', getInbound)
  router.patch('/api/mail/inbox/:id', patchInbound)
  methodGuard(router, '/api/mail/inbox/:id', ['GET', 'PATCH'])
  router.post('/api/mail/inbox/:id/reply', createReplyDraft)
  methodGuard(router, '/api/mail/inbox/:id/reply', ['POST'])
  router.get('/api/mail/inbox/:id/attachments/:position', downloadAttachment)
  methodGuard(router, '/api/mail/inbox/:id/attachments/:position', ['GET'])
}
