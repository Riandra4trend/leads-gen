import type { TCampaignSummary } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import { created, methodGuard, noContent, ok, readJson, readQuery } from '../lib/http'
import { pageMeta, pageRequest, type Paginated } from '../lib/pagination'
import { requireUser } from '../security/gate'
import { LARGE_BODY_LIMIT, likePattern, notFound, pathParam } from './api-helpers'
import { previewCampaign, sendCampaignTest } from './campaign-preview'
import { clearRecipients, listRecipients, uploadRecipients } from './campaign-recipients'
import {
  campaignCreateSchema,
  campaignListQuerySchema,
  campaignUpdateSchema,
  launchSchema,
  previewSchema,
  recipientListQuerySchema,
  recipientUploadSchema,
  resumeSchema,
  testSendSchema,
} from './campaign-schemas'
import {
  countsByCampaign,
  countsForPageSql,
  emptyCounts,
  loadCampaign,
  SELECT_CAMPAIGN,
  toCampaignSummary,
  type CampaignRow,
  type CountRow,
} from './campaigns-repo'
import {
  cancelCampaign,
  createCampaign,
  deleteCampaign,
  launchCampaign,
  pauseCampaign,
  resumeCampaign,
  updateCampaign,
} from './campaigns-service'
import { emptyBodySchema } from './schemas'

// 6.0.1: recipient uploads may be up to 1 MiB.
const RECIPIENT_UPLOAD_LIMIT = 1024 * 1024

const SORT_COLUMNS = {
  created_at: 'c.created_at',
  updated_at: 'c.updated_at',
  name: 'c.name COLLATE NOCASE',
} as const

async function list(c: AppContext): Promise<Response> {
  const query = readQuery(c, campaignListQuerySchema, 'api')
  const request = pageRequest(query.page, query.per_page)
  const conditions: string[] = []
  const params: (string | number)[] = []
  if (query.status !== undefined) {
    conditions.push('c.status = ?')
    params.push(query.status)
  }
  const pattern = likePattern(query.q)
  if (pattern !== null) {
    conditions.push("(c.name LIKE ? ESCAPE '\\' OR c.from_address LIKE ? ESCAPE '\\')")
    params.push(pattern, pattern)
  }
  const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`
  const order = `${SORT_COLUMNS[query.sort]} ${query.order === 'asc' ? 'ASC' : 'DESC'}, c.id DESC`
  const page = `${where} ORDER BY ${order} LIMIT ? OFFSET ?`
  const pageParams = [...params, request.perPage, request.offset]
  const db = c.var.deps.db
  // The counts for the page come from one grouped query over the same page of ids.
  const [total, rows, counts] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM campaigns c ${where}`).bind(...params),
    db.prepare(`${SELECT_CAMPAIGN} ${page}`).bind(...pageParams),
    db.prepare(countsForPageSql(`SELECT c.id FROM campaigns c ${page}`)).bind(...pageParams),
  ])
  const byCampaign = countsByCampaign(counts.results as CountRow[])
  const body: Paginated<TCampaignSummary> = {
    data: (rows.results as CampaignRow[]).map((row) =>
      toCampaignSummary(row, byCampaign.get(row.id) ?? emptyCounts()),
    ),
    pagination: pageMeta(request, (total.results[0] as { total: number } | undefined)?.total ?? 0),
  }
  return ok(c, body)
}

async function create(c: AppContext): Promise<Response> {
  const input = await readJson(c, campaignCreateSchema, { mode: 'api', maxBytes: LARGE_BODY_LIMIT })
  return created(c, await createCampaign(c, input))
}

async function get(c: AppContext): Promise<Response> {
  const { deps } = c.var
  const campaign = await loadCampaign(deps, pathParam(c, 'id'), deps.clock.now())
  if (campaign === null) notFound('campaign')
  return ok(c, campaign)
}

async function update(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const input = await readJson(c, campaignUpdateSchema, { mode: 'api', maxBytes: LARGE_BODY_LIMIT })
  return ok(c, await updateCampaign(c, id, input))
}

async function remove(c: AppContext): Promise<Response> {
  await deleteCampaign(c, pathParam(c, 'id'))
  return noContent(c)
}

async function recipients(c: AppContext): Promise<Response> {
  const query = readQuery(c, recipientListQuerySchema, 'api')
  return ok(c, await listRecipients(c.var.deps.db, pathParam(c, 'id'), query))
}

async function upload(c: AppContext): Promise<Response> {
  requireUser(c)
  const id = pathParam(c, 'id')
  const input = await readJson(c, recipientUploadSchema, {
    mode: 'api',
    maxBytes: RECIPIENT_UPLOAD_LIMIT,
  })
  return ok(c, await uploadRecipients(c, id, input))
}

async function clear(c: AppContext): Promise<Response> {
  await clearRecipients(c, pathParam(c, 'id'))
  return noContent(c)
}

async function preview(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const input = await readJson(c, previewSchema, { mode: 'api' })
  return ok(c, await previewCampaign(c.var.deps, id, input))
}

async function test(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const input = await readJson(c, testSendSchema, { mode: 'api' })
  return ok(c, await sendCampaignTest(c, id, input))
}

async function launch(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const input = await readJson(c, launchSchema, { mode: 'api' })
  return ok(c, await launchCampaign(c, id, input))
}

async function pause(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  await readJson(c, emptyBodySchema, { mode: 'api' })
  return ok(c, await pauseCampaign(c, id))
}

async function resume(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  const input = await readJson(c, resumeSchema, { mode: 'api' })
  return ok(c, await resumeCampaign(c, id, input.acknowledge === true))
}

async function cancel(c: AppContext): Promise<Response> {
  const id = pathParam(c, 'id')
  await readJson(c, emptyBodySchema, { mode: 'api' })
  return ok(c, await cancelCampaign(c, id))
}

export function registerCampaignRoutes(router: AppHono): void {
  router.get('/api/mail/campaigns', list)
  router.post('/api/mail/campaigns', create)
  methodGuard(router, '/api/mail/campaigns', ['GET', 'POST'])
  router.get('/api/mail/campaigns/:id', get)
  router.put('/api/mail/campaigns/:id', update)
  router.delete('/api/mail/campaigns/:id', remove)
  methodGuard(router, '/api/mail/campaigns/:id', ['GET', 'PUT', 'DELETE'])
  router.get('/api/mail/campaigns/:id/recipients', recipients)
  router.post('/api/mail/campaigns/:id/recipients', upload)
  router.delete('/api/mail/campaigns/:id/recipients', clear)
  methodGuard(router, '/api/mail/campaigns/:id/recipients', ['GET', 'POST', 'DELETE'])
  const actions = { preview, test, launch, pause, resume, cancel } as const
  for (const [name, handler] of Object.entries(actions)) {
    router.post(`/api/mail/campaigns/:id/${name}`, handler)
    methodGuard(router, `/api/mail/campaigns/:id/${name}`, ['POST'])
  }
}
