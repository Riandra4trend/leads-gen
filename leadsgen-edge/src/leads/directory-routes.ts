import type { AppContext, AppHono } from '../contracts/http'
import { methodGuard, readJson, readQuery } from '../lib/http'
import { pageRequest } from '../lib/pagination'
import { websiteContactFinder } from './contacts'
import { ensureMeta } from './directory-store'
import { explore } from './explore'
import { ycFounderSource } from './founders'
import { inspect } from './inspect'
import { parseExploreSort, parseOrder, parseTeamSize } from './parsing'
import { profileReader } from './profile-repo'
import { legacyHandler } from './route-helpers'
import { exploreQuerySchema, startupRequestSchema } from './schemas'
import { nonBlank } from './text'
import { trackerRepo } from './tracker-repo'
import type { ExploreQuery, HuntCriteria } from './types'

async function listBatches(c: AppContext): Promise<Response> {
  const deps = c.var.deps
  return c.json(await ensureMeta(deps, c.var.budget, deps.clock.now()))
}

// Rust `ExploreParams::into_parts` parses sort, then size, then order; the use case then checks
// the batch (blank, then the slug) before reading the directory.
async function exploreStartups(c: AppContext): Promise<Response> {
  const params = readQuery(c, exploreQuerySchema, 'legacy')
  const sort = parseExploreSort(params.sort)
  const criteria: HuntCriteria = {
    batch: params.batch,
    team_size: parseTeamSize(params.size),
    industry: nonBlank(params.industry),
    limit: null,
    dry_run: true,
  }
  const query: ExploreQuery = {
    search: nonBlank(params.q),
    hideContacted: params.hide_contacted ?? false,
    sort,
    direction: parseOrder(params.order, 'asc'),
    page: pageRequest(params.page, params.per_page),
  }
  const deps = c.var.deps
  return c.json(await explore(deps, c.var.budget, criteria, query, deps.clock.now()))
}

async function inspectStartup(c: AppContext): Promise<Response> {
  const { startup } = await readJson(c, startupRequestSchema, { mode: 'legacy' })
  const deps = c.var.deps
  const budget = c.var.budget
  const profile = await profileReader(deps.db).snapshot()
  const insight = await inspect(startup, profile, {
    founders: ycFounderSource(deps, budget),
    contacts: websiteContactFinder(deps, budget),
    repository: trackerRepo(deps.db),
  })
  return c.json(insight)
}

export function directoryRoutes(router: AppHono): void {
  router.get('/api/batches', legacyHandler(listBatches))
  methodGuard(router, '/api/batches', ['GET'])
  router.get('/api/startups', legacyHandler(exploreStartups))
  methodGuard(router, '/api/startups', ['GET'])
  router.post('/api/startups/inspect', legacyHandler(inspectStartup))
  methodGuard(router, '/api/startups/inspect', ['POST'])
}
