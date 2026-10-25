import type { Deps } from '../deps'
import { createBudget, REQUEST_LIMITS, type Budget } from '../lib/budget'
import { legacy, LegacyError } from '../lib/errors'
import { batchSlug } from './batch-slug'
import { industryTokens } from './directory-parse'
import { ensureBatch, huntCandidates, MAX_INDUSTRY_TOKENS } from './directory-store'
import { emptyReport, validateHunt } from './hunt-core'
import { finishRun, HUNT_LEASE_MS } from './hunt-finish'
import { huntRepo, parseCriteria, type HuntRunRow } from './hunt-repo'
import { profileReader } from './profile-repo'

export const MAX_PREPARE_ATTEMPTS = 3
export const PREPARE_EXHAUSTED =
  'startup directory error: the batch could not be prepared within platform limits'

type PrepareDeps = Pick<Deps, 'db' | 'fetch' | 'random' | 'log' | 'config'>

async function fail(deps: PrepareDeps, run: HuntRunRow, token: string, error: string, now: number) {
  await finishRun(deps, {
    runId: run.id,
    token,
    criteria: parseCriteria(run),
    report: emptyReport(0),
    status: 'failed',
    error,
    now,
  })
}

// Validation in Rust order, the D1 directory sync, then one batch that stores the filtered
// candidates in source order and marks the run running. Validation and directory failures end the
// run with the Rust text (they surface as HuntRun.error, as in Rust). The caller holds the lease.
export async function prepareClaimedRun(
  deps: PrepareDeps,
  budget: Budget,
  run: HuntRunRow,
  token: string,
  now: number,
): Promise<void> {
  if (run.prepare_attempts >= MAX_PREPARE_ATTEMPTS) {
    await fail(deps, run, token, PREPARE_EXHAUSTED, now)
    return
  }
  const repo = huntRepo(deps.db)
  if (!(await repo.prepareAttempt(run.id, token, now))) return
  const criteria = parseCriteria(run)
  try {
    const profile = criteria.dry_run ? null : await profileReader(deps.db).snapshot()
    validateHunt(criteria, profile)
    const slug = batchSlug(criteria.batch)
    const tokens = industryTokens(criteria.industry)
    if (tokens.length > MAX_INDUSTRY_TOKENS) throw legacy.invalidInput('too many industry keywords')
    await ensureBatch(deps, budget, slug, criteria.batch, now)
    const startups = await huntCandidates(deps.db, slug, criteria.team_size, tokens)
    const started = await repo.storeCandidates(run.id, token, startups, now)
    deps.log.info('hunt.prepared', { run_id: run.id, discovered: startups.length, started })
  } catch (error) {
    if (!(error instanceof LegacyError)) throw error
    await fail(deps, run, token, error.message, now)
  }
}

// Runs in ctx.waitUntil right after POST /api/hunt with a fresh request budget; if the lease is
// taken (a tick got there first) the tick prepares instead.
export async function prepareInBackground(deps: Deps, runId: string): Promise<void> {
  const repo = huntRepo(deps.db)
  const now = deps.clock.now()
  const token = deps.ids.newId('lease')
  try {
    const run = await repo.claimLease(token, now + HUNT_LEASE_MS, now)
    if (run === null) return
    try {
      if (run.id === runId && run.status === 'preparing') {
        await prepareClaimedRun(deps, createBudget(REQUEST_LIMITS, deps.clock), run, token, now)
      }
    } finally {
      await repo.releaseLease(run.id, token)
    }
  } catch (error) {
    deps.log.error('hunt.prepare_failed', { run_id: runId, error })
  }
}
