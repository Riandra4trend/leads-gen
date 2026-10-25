import type { AppContext, AppHono } from '../contracts/http'
import { legacy } from '../lib/errors'
import { methodGuard, readQuery } from '../lib/http'
import { pageRequest } from '../lib/pagination'
import { requireUser } from '../security/gate'
import { resetAuditStatement } from './audit'
import { parseApplicationSort, parseApplicationStatus, parseOrder } from './parsing'
import { legacyHandler, requestMeta } from './route-helpers'
import { applicationsQuerySchema, resetQuerySchema } from './schemas'
import { nonBlank } from './text'
import { resetStatement, trackerRepo } from './tracker-repo'

// Rust `ApplicationParams::into_query`: status, then sort, then order (default desc).
async function listApplications(c: AppContext): Promise<Response> {
  const params = readQuery(c, applicationsQuerySchema, 'legacy')
  const status = nonBlank(params.status)
  const page = await trackerRepo(c.var.deps.db).listPage({
    status: status === null ? null : parseApplicationStatus(status),
    sort: parseApplicationSort(params.sort),
    direction: parseOrder(params.order, 'desc'),
    search: nonBlank(params.q),
    page: pageRequest(params.page, params.per_page),
  })
  return c.json(page)
}

async function applicationsSummary(c: AppContext): Promise<Response> {
  return c.json(await trackerRepo(c.var.deps.db).summary())
}

// The hunt check and the delete are one statement, so a hunt starting concurrently cannot slip in
// between; with nothing deleted, one follow-up read tells "hunt running" from "no such rows".
async function resetApplications(c: AppContext): Promise<Response> {
  const params = readQuery(c, resetQuerySchema, 'legacy')
  const slug = nonBlank(params.slug)
  const user = requireUser(c)
  const db = c.var.deps.db
  const [, deleted] = await db.batch([
    resetAuditStatement(db, user, slug, requestMeta(c)),
    resetStatement(db, slug),
  ])
  const removed = deleted.meta.changes ?? 0
  if (removed === 0 && (await trackerRepo(db).huntActive())) {
    throw legacy.plain(409, 'a hunt is running, try again when it finishes')
  }
  return c.json({ removed })
}

export function applicationRoutes(router: AppHono): void {
  router.get('/api/applications', legacyHandler(listApplications))
  router.delete('/api/applications', legacyHandler(resetApplications))
  methodGuard(router, '/api/applications', ['GET', 'DELETE'])
  router.get('/api/applications/summary', legacyHandler(applicationsSummary))
  methodGuard(router, '/api/applications/summary', ['GET'])
}
