import type { AppContext, AppHono } from '../contracts/http'
import { auditStatement, guardedAuditStatement } from '../lib/audit'
import { isUniqueViolation } from '../lib/d1'
import { apiError, legacy } from '../lib/errors'
import { methodGuard, readJson } from '../lib/http'
import { actorOf, requireUser } from '../security/gate'
import { actorLabel } from './audit'
import {
  assembleHuntRun,
  EMPTY_HUNT_RUN,
  etagOf,
  huntRepo,
  parseCriteria,
  type HuntRunRow,
} from './hunt-repo'
import { prepareInBackground } from './hunt-prepare'
import { parseTeamSize } from './parsing'
import { profileReader } from './profile-repo'
import { legacyHandler, requestMeta } from './route-helpers'
import { emptyBodySchema, huntRequestSchema } from './schemas'
import { ensureCanSend } from './send-guards'
import { nonBlank } from './text'
import type { HuntCriteria } from './types'

const POLL_CACHE = 'private, no-cache'

function matchesEtag(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false
  return header.split(',').some((tag) => {
    const trimmed = tag.trim()
    return trimmed === '*' || trimmed === etag || trimmed === `W/${etag}`
  })
}

async function huntRunBody(c: AppContext, run: HuntRunRow | null) {
  if (run === null) return { ...EMPTY_HUNT_RUN, events: [] }
  return assembleHuntRun(run, await huntRepo(c.var.deps.db).eventsFor(run.id))
}

// The run row alone decides a 304, so polling an unchanged hunt costs one small read.
async function huntStatus(c: AppContext): Promise<Response> {
  const run = await huntRepo(c.var.deps.db).latest()
  if (run === null) return c.json(EMPTY_HUNT_RUN)
  const headers = { ETag: etagOf(run), 'Cache-Control': POLL_CACHE }
  if (matchesEtag(c.req.header('If-None-Match'), headers.ETag)) return c.body(null, 304, headers)
  return c.json(await huntRunBody(c, run), 200, headers)
}

// Rust order: JSON, size, then (live runs only) ensure_can_send, then the single-flight claim.
// Batch validity, resume presence and a zero daily limit surface later as HuntRun.error.
async function startHunt(c: AppContext): Promise<Response> {
  const request = await readJson(c, huntRequestSchema, { mode: 'legacy' })
  const criteria: HuntCriteria = {
    batch: request.batch,
    team_size: parseTeamSize(request.size),
    industry: nonBlank(request.industry),
    limit: request.limit,
    dry_run: request.dry_run,
  }
  const deps = c.var.deps
  if (!criteria.dry_run) ensureCanSend(deps, await profileReader(deps.db).snapshot())

  const user = requireUser(c)
  const meta = requestMeta(c)
  const runId = deps.ids.newId('hnt')
  try {
    await deps.db.batch([
      huntRepo(deps.db).startStatement(runId, criteria, user.id, meta.at),
      auditStatement(deps.db, {
        at: meta.at,
        actor: actorOf(c),
        action: 'outreach.hunt_started',
        subjectType: 'hunt',
        subjectId: runId,
        summary: `${actorLabel(user)} started ${criteria.dry_run ? 'a dry-run' : 'an'} auto hunt on ${criteria.batch}`,
        detail: { criteria },
        ip: meta.ip,
        requestId: meta.requestId,
      }),
    ])
  } catch (error) {
    if (isUniqueViolation(error)) throw legacy.plain(409, 'a hunt is already running')
    throw error
  }
  c.executionCtx.waitUntil(prepareInBackground(deps, runId))
  return c.json({ started: true, poll: '/hunt' }, 202)
}

async function cancelHunt(c: AppContext): Promise<Response> {
  await readJson(c, emptyBodySchema, { mode: 'api' })
  const user = requireUser(c)
  const meta = requestMeta(c)
  const db = c.var.deps.db
  const repo = huntRepo(db)
  const active = await repo.latest()
  if (active === null || active.active_slot === null) {
    throw apiError('invalid_state', 'no hunt is running', { status: active?.status ?? 'none' })
  }
  const [, canceled] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: meta.at,
        actor: actorOf(c),
        action: 'outreach.hunt_canceled',
        subjectType: 'hunt',
        subjectId: active.id,
        summary: `${actorLabel(user)} stopped the auto hunt on ${parseCriteria(active).batch}`,
        ip: meta.ip,
        requestId: meta.requestId,
      },
      'EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?12 AND active_slot = 1)',
      [active.id],
    ),
    repo.cancelStatement(meta.at),
  ])
  if (canceled.results.length === 0) {
    throw apiError('invalid_state', 'no hunt is running', { status: 'finished' })
  }
  return c.json(await huntRunBody(c, await repo.latest()))
}

export function huntRoutes(router: AppHono): void {
  router.get('/api/hunt', legacyHandler(huntStatus))
  router.post('/api/hunt', legacyHandler(startHunt))
  methodGuard(router, '/api/hunt', ['GET', 'POST'])
  router.post('/api/hunt/cancel', cancelHunt)
  methodGuard(router, '/api/hunt/cancel', ['POST'])
}
