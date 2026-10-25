import type { TMessageSummary } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import { created, methodGuard, noContent, ok, readJson, readQuery } from '../lib/http'
import { pageMeta, pageRequest, type Paginated } from '../lib/pagination'
import { requireUser } from '../security/gate'
import { LARGE_BODY_LIMIT, likePattern, notFound, pathParam } from './api-helpers'
import { createComposeDraft, deleteMessage, duplicateMessage, updateDraft } from './drafts'
import { cancelMessage, retryMessage } from './message-actions'
import { loadMessage, SELECT_SUMMARY, toMessageSummary, type SummaryRow } from './messages-repo'
import {
  cancelSchema,
  draftInputSchema,
  draftUpdateSchema,
  emptyBodySchema,
  messageListQuerySchema,
  sendSchema,
  type MessageBox,
} from './schemas'
import { sendMessage } from './send-message'

const BOX_STATUSES: Record<Exclude<MessageBox, 'all'>, readonly string[]> = {
  drafts: ['draft'],
  scheduled: ['scheduled'],
  outbox: ['queued', 'sending'],
  sent: ['sent'],
  failed: ['failed'],
  canceled: ['canceled'],
}

async function listMessages(c: AppContext): Promise<Response> {
  const query = readQuery(c, messageListQuerySchema, 'api')
  const request = pageRequest(query.page, query.per_page)
  const conditions: string[] = []
  const params: (string | number)[] = []
  if (query.box !== 'all') {
    const statuses = BOX_STATUSES[query.box]
    conditions.push(`m.status IN (${statuses.map(() => '?').join(', ')})`)
    params.push(...statuses)
  }
  if (query.kind !== undefined) {
    conditions.push('m.kind = ?')
    params.push(query.kind)
  }
  if (query.campaign_id !== undefined) {
    conditions.push('m.campaign_id = ?')
    params.push(query.campaign_id)
  }
  const pattern = likePattern(query.q)
  if (pattern !== null) {
    conditions.push(
      "(m.subject LIKE ? ESCAPE '\\' OR m.to_json LIKE ? ESCAPE '\\' OR m.from_address LIKE ? ESCAPE '\\')",
    )
    params.push(pattern, pattern, pattern)
  }
  const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`
  // The sort column comes from a whitelist (6.0.3); the tie-break is always id DESC.
  const order = `m.${query.sort} ${query.order === 'asc' ? 'ASC' : 'DESC'}, m.id DESC`
  const db = c.var.deps.db
  const [total, page] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM messages m ${where}`).bind(...params),
    db
      .prepare(`${SELECT_SUMMARY} ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .bind(...params, request.perPage, request.offset),
  ])
  const body: Paginated<TMessageSummary> = {
    data: (page.results as SummaryRow[]).map(toMessageSummary),
    pagination: pageMeta(request, (total.results[0] as { total: number } | undefined)?.total ?? 0),
  }
  return ok(c, body)
}

async function createDraft(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const input = await readJson(c, draftInputSchema, { mode: 'api', maxBytes: LARGE_BODY_LIMIT })
  return created(c, await createComposeDraft(c.var.deps, user, input))
}

async function getMessage(c: AppContext): Promise<Response> {
  const message = await loadMessage(c.var.deps.db, pathParam(c, 'id'))
  if (message === null) notFound('message')
  return ok(c, message)
}

async function saveDraft(c: AppContext): Promise<Response> {
  requireUser(c)
  const id = pathParam(c, 'id')
  const input = await readJson(c, draftUpdateSchema, { mode: 'api', maxBytes: LARGE_BODY_LIMIT })
  return ok(c, await updateDraft(c.var.deps, id, input))
}

async function removeMessage(c: AppContext): Promise<Response> {
  requireUser(c)
  await deleteMessage(c.var.deps, pathParam(c, 'id'))
  return noContent(c)
}

async function send(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const input = await readJson(c, sendSchema, { mode: 'api' })
  return ok(c, await sendMessage(c, id, input))
}

async function cancel(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const input = await readJson(c, cancelSchema, { mode: 'api' })
  return ok(c, await cancelMessage(c, id, input.to_draft === true))
}

async function retry(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  await readJson(c, emptyBodySchema, { mode: 'api' })
  return ok(c, await retryMessage(c, id))
}

async function duplicate(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const id = pathParam(c, 'id')
  await readJson(c, emptyBodySchema, { mode: 'api' })
  return created(c, await duplicateMessage(c.var.deps, user, id))
}

export function registerMessageRoutes(router: AppHono): void {
  router.get('/api/mail/messages', listMessages)
  router.post('/api/mail/messages', createDraft)
  methodGuard(router, '/api/mail/messages', ['GET', 'POST'])
  router.get('/api/mail/messages/:id', getMessage)
  router.put('/api/mail/messages/:id', saveDraft)
  router.delete('/api/mail/messages/:id', removeMessage)
  methodGuard(router, '/api/mail/messages/:id', ['GET', 'PUT', 'DELETE'])
  router.post('/api/mail/messages/:id/send', send)
  methodGuard(router, '/api/mail/messages/:id/send', ['POST'])
  router.post('/api/mail/messages/:id/cancel', cancel)
  methodGuard(router, '/api/mail/messages/:id/cancel', ['POST'])
  router.post('/api/mail/messages/:id/retry', retry)
  methodGuard(router, '/api/mail/messages/:id/retry', ['POST'])
  router.post('/api/mail/messages/:id/duplicate', duplicate)
  methodGuard(router, '/api/mail/messages/:id/duplicate', ['POST'])
}
