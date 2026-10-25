import type { TickContext, TickStep } from '../contracts/scheduler'
import type { Deps } from '../deps'
import { CPU_UNITS, type Budget } from '../lib/budget'
import { errorMessage } from '../lib/errors'
import { utcDay } from '../lib/time'
import { previewOf } from './compose'
import { websiteContactFinder } from './contacts'
import { ycFounderSource } from './founders'
import { processStartup } from './hunt-core'
import { finishRun, HUNT_LEASE_MS } from './hunt-finish'
import { prepareClaimedRun } from './hunt-prepare'
import {
  HUNT_WINDOW_SQL,
  huntRepo,
  parseCriteria,
  type CandidateRow,
  type HuntRepo,
  type HuntRunRow,
  type HuntStatus,
} from './hunt-repo'
import type { HuntPorts, ProfileSnapshot } from './ports'
import { profileRowStatement, snapshotOf, type ProfileRow } from './profile-repo'
import { scrapeBudget } from './scrape-budget'
import { contentLengthProblem, SENDER_NOT_SET } from './send-guards'
import { clip, rustTrim } from './text'
import { trackerRepo } from './tracker-repo'
import type {
  Contact,
  EmailPreview,
  HuntCriteria,
  HuntOutcomeKind,
  HuntReport,
  NewApplication,
  Startup,
} from './types'

export const MAX_STARTUP_ATTEMPTS = 3
export const MAX_STEP_ERRORS = 5
export const SCRAPE_FETCHES = 15
const WINDOW_SIZE = 50
// The batch file is one request plus at most two redirect hops; running short of fetches midway
// would end the run with a directory error instead of retrying on the next tick.
const PREPARE_COST = { cpu: CPU_UNITS.directorySync, fetches: 3, storage: 4 }
const RESUME_REQUIRED = 'invalid input: a resume attachment is required unless running with dry run'

export function poisonDetail(slug: string): string {
  return `scraping error: ${slug} could not be processed within platform limits`
}

type StepSummary = Record<string, number>

type RunState = {
  cursor: number
  processed: number
  report: HuntReport
  stepErrors: number
}

type Stepper = {
  t: TickContext
  repo: HuntRepo
  run: HuntRunRow
  token: string
  criteria: HuntCriteria
  state: RunState
  summary: StepSummary
}

function stateOf(run: HuntRunRow): RunState {
  return {
    cursor: run.cursor,
    processed: run.processed,
    report: {
      discovered: run.discovered ?? 0,
      already_processed: run.already_processed,
      skipped_no_website: run.skipped_no_website,
      no_contact: run.no_contact,
      previewed: run.previewed,
      applied: run.applied,
      send_failed: run.send_failed,
      daily_limit_reached: run.daily_limit_reached === 1,
    },
    stepErrors: run.step_errors,
  }
}

function scrapingPorts(
  deps: Deps,
  budget: Budget,
): Pick<HuntPorts, 'founders' | 'contacts' | 'suppression'> {
  return {
    founders: ycFounderSource(deps, budget),
    contacts: websiteContactFinder(deps, budget),
    suppression: {
      isSuppressed: async (address) => (await deps.pipeline.suppressedAmong([address])).length > 0,
    },
  }
}

async function commit(
  stepper: Stepper,
  candidate: CandidateRow,
  kind: HuntOutcomeKind,
  outcome: {
    detail?: string
    contact?: Contact | null
    email?: EmailPreview | null
    application?: NewApplication | null
  } = {},
): Promise<boolean> {
  const committed = await stepper.repo.commit({
    runId: stepper.run.id,
    token: stepper.token,
    position: candidate.position,
    slug: candidate.slug,
    companyName: candidate.company_name,
    kind,
    detail: outcome.detail ?? null,
    contact: outcome.contact ?? null,
    email: outcome.email ?? null,
    application: outcome.application ?? null,
    updatedAt: stepper.t.deps.clock.now(),
  })
  if (!committed) return false
  const state = stepper.state
  state.cursor += 1
  state.stepErrors = 0
  state.report[kind] += 1
  if (kind !== 'already_processed') state.processed += 1
  stepper.summary.committed += 1
  return true
}

async function finish(
  stepper: Stepper,
  status: Extract<HuntStatus, 'succeeded' | 'failed'>,
  error: string | null,
  dailyLimitReached = false,
): Promise<void> {
  stepper.state.report.daily_limit_reached = dailyLimitReached
  await finishRun(stepper.t.deps, {
    runId: stepper.run.id,
    token: stepper.token,
    criteria: stepper.criteria,
    report: stepper.state.report,
    status,
    error,
    now: stepper.t.deps.clock.now(),
  })
}

function contactOf(candidate: CandidateRow): Contact | null {
  return candidate.contact_json === null ? null : (JSON.parse(candidate.contact_json) as Contact)
}

function emailOf(candidate: CandidateRow): EmailPreview | null {
  return candidate.email_json === null ? null : (JSON.parse(candidate.email_json) as EmailPreview)
}

type Window = { rows: CandidateRow[]; existing: Set<string> }

async function loadWindow(stepper: Stepper, cursor: number): Promise<Window> {
  const rows = await stepper.repo.window(stepper.run.id, cursor)
  return { rows, existing: await stepper.repo.existing(rows.map((row) => row.slug)) }
}

type Next = { kind: 'candidate'; row: CandidateRow } | { kind: 'done' } | { kind: 'stop' }

async function candidateAt(stepper: Stepper, window: Window): Promise<Next> {
  const cursor = stepper.state.cursor
  const found = window.rows.find((row) => row.position === cursor)
  if (found !== undefined) return { kind: 'candidate', row: found }
  if (window.rows.length < WINDOW_SIZE) return { kind: 'done' }
  if (!stepper.t.budget.take('storage', 2)) return { kind: 'stop' }
  const next = await loadWindow(stepper, cursor)
  window.rows = next.rows
  window.existing = next.existing
  const row = window.rows.find((candidate) => candidate.position === cursor)
  return row === undefined ? { kind: 'done' } : { kind: 'candidate', row }
}

type Resolved = 'reverted' | 'applied' | 'failed' | 'stop'

// A candidate whose message was created by an earlier tick: its fate is read from the pipeline
// (APPLIED was already written by the hunt kind hook when it was sent).
async function resolveSending(stepper: Stepper, candidate: CandidateRow): Promise<Resolved> {
  const { t, repo, run, token } = stepper
  if (!t.budget.take('storage')) return 'stop'
  const message =
    candidate.message_id === null ? null : await t.deps.pipeline.messageState(candidate.message_id)
  if (message === null) {
    // The isolate died before the message existed: process the startup again.
    if (!(await repo.candidateRevert(run.id, token, candidate.position))) return 'stop'
    candidate.state = 'pending'
    candidate.message_id = null
    candidate.contact_json = null
    candidate.email_json = null
    return 'reverted'
  }
  if (message.status !== 'sent' && message.status !== 'failed' && message.status !== 'canceled') {
    return 'stop'
  }
  if (!t.budget.take('storage')) return 'stop'
  const sent = message.status === 'sent'
  const committed = await commit(stepper, candidate, sent ? 'applied' : 'send_failed', {
    detail: sent ? undefined : `mailer error: ${message.lastError ?? 'the send failed'}`,
    contact: contactOf(candidate),
    email: emailOf(candidate),
  })
  if (!committed) return 'stop'
  return sent ? 'applied' : 'failed'
}

type DailyBudget = 'ok' | 'paused' | 'exhausted' | 'stop'

async function dailyBudget(stepper: Stepper): Promise<DailyBudget> {
  const { t } = stepper
  if (!t.budget.take('storage')) return 'stop'
  const left = await stepper.repo.remaining(utcDay(t.now), t.deps.config.dailySendCapDefault)
  if (left === null) return 'stop'
  if (left.mail_paused_until !== null && left.mail_paused_until > t.now) return 'paused'
  const remaining = Math.min(
    left.daily_limit - left.applied_today,
    left.daily_limit - left.outreach_today,
    left.daily_cap - left.sent_today,
  )
  return remaining <= 0 ? 'exhausted' : 'ok'
}

type Processed = 'recorded' | 'committed' | 'skipped' | 'stop'

// Scrape one startup and commit (or hand to the pipeline) its outcome. The caller has taken the
// startup's budget: 15 fetches, its CPU units and 6 storage operations.
async function processCandidate(
  stepper: Stepper,
  candidate: CandidateRow,
  profile: ProfileSnapshot,
): Promise<Processed> {
  const { t, repo, run, token, criteria } = stepper
  const dryRun = criteria.dry_run
  if (!(await repo.candidateAttempt(run.id, token, candidate.position))) return 'stop'
  candidate.attempts += 1

  const startup = JSON.parse(candidate.startup_json) as Startup
  const scrape = scrapeBudget(SCRAPE_FETCHES)
  let result
  try {
    result = await processStartup(startup, dryRun, profile, scrapingPorts(t.deps, scrape))
  } finally {
    t.budget.refund('fetches', scrape.unusedFetches())
  }

  if (result.kind === 'skipped_no_website' || result.kind === 'no_contact') {
    const done = await commit(stepper, candidate, result.kind, { application: result.record })
    return done ? (dryRun ? 'committed' : 'recorded') : 'stop'
  }
  const email = previewOf(result.email)
  if (result.kind === 'previewed') {
    const done = await commit(stepper, candidate, 'previewed', { contact: result.contact, email })
    return done ? 'committed' : 'stop'
  }

  // A manual send or skip may have recorded the startup while it was being scraped.
  if (await trackerRepo(t.deps.db).exists(startup.slug)) {
    return (await commit(stepper, candidate, 'already_processed')) ? 'skipped' : 'stop'
  }
  // A template whose variables expand past the message limits cannot be sent; like a rejected
  // send it is reported and not recorded, so a later hunt retries it after the template changes.
  const tooLong = contentLengthProblem(result.email.subject, result.email.body)
  if (tooLong !== null) {
    const done = await commit(stepper, candidate, 'send_failed', {
      detail: `invalid input: ${tooLong}`,
      contact: result.contact,
      email,
    })
    return done ? 'committed' : 'stop'
  }
  const messageId = t.deps.ids.newId('msg')
  if (
    !(await repo.candidateClaim(
      run.id,
      token,
      candidate.position,
      messageId,
      result.contact,
      email,
    ))
  ) {
    return 'stop'
  }
  candidate.state = 'sending'
  candidate.message_id = messageId
  candidate.contact_json = JSON.stringify(result.contact)
  candidate.email_json = JSON.stringify(email)

  const created = await t.deps.pipeline.createClaimedOutreach(
    {
      messageId,
      kind: 'hunt',
      ycSlug: startup.slug,
      companyName: startup.name,
      website: startup.website,
      fromAddress: profile.senderAddress,
      fromName: profile.senderName,
      to: result.contact.email,
      replyTo: rustTrim(profile.applicant.email) === '' ? null : profile.applicant.email,
      subject: result.email.subject,
      body: result.email.body,
      resumeAttachmentId: profile.resume?.attachmentId ?? '',
      huntRunId: run.id,
      createdBy: run.created_by,
    },
    t.now,
  )
  if (!created.ok) {
    await repo.candidateRevert(run.id, token, candidate.position)
    candidate.state = 'pending'
    candidate.message_id = null
    if (created.reason !== 'in_progress') await finish(stepper, 'succeeded', null, true)
    return 'stop'
  }
  const outcome = await t.deps.pipeline.dispatchClaimed(
    created.messageId,
    created.leaseToken,
    t.budget,
  )
  if (outcome.state === 'sent') {
    const done = await commit(stepper, candidate, 'applied', { contact: result.contact, email })
    return done ? 'recorded' : 'stop'
  }
  if (outcome.state === 'failed') {
    const done = await commit(stepper, candidate, 'send_failed', {
      detail: `mailer error: ${outcome.detail}`,
      contact: result.contact,
      email,
    })
    return done ? 'committed' : 'stop'
  }
  // Unknown outcome: the dispatcher retries with the same idempotency key, and a later tick reads
  // the message's final state through the candidate's `sending` row.
  return 'stop'
}

// The per-tick loop of DESIGN 7.9: resume a startup left in flight, then the Rust order of checks
// (limit, already processed, daily budget recomputed from D1, process), at most
// HUNT_STARTUPS_PER_TICK scraped startups, and every outcome committed under the run lease.
async function advance(stepper: Stepper): Promise<void> {
  const { t, criteria, state } = stepper
  const db = t.deps.db
  if (!t.budget.take('storage', 2)) return
  const [windowResult, profileResult] = await db.batch([
    db.prepare(HUNT_WINDOW_SQL).bind(stepper.run.id, state.cursor),
    profileRowStatement(db),
  ])
  const rows = windowResult.results as CandidateRow[]
  const window: Window = {
    rows,
    existing: await stepper.repo.existing(rows.map((row) => row.slug)),
  }
  const profile = snapshotOf(profileResult.results[0] as ProfileRow)
  let processedThisTick = 0

  for (;;) {
    if (t.budget.expired()) return
    const next = await candidateAt(stepper, window)
    if (next.kind === 'stop') return
    if (next.kind === 'done') {
      await finish(stepper, 'succeeded', null)
      return
    }
    const candidate = next.row
    if (candidate.state === 'done') {
      throw new Error(
        `hunt candidate ${candidate.position} is done but the cursor still points at it`,
      )
    }
    if (candidate.state === 'sending') {
      const resolved = await resolveSending(stepper, candidate)
      if (resolved === 'stop') return
      if (resolved === 'applied') window.existing.add(candidate.slug)
      continue
    }
    if (criteria.limit !== null && state.processed >= criteria.limit) {
      await finish(stepper, 'succeeded', null)
      return
    }
    if (window.existing.has(candidate.slug)) {
      if (!t.budget.take('storage') || !(await commit(stepper, candidate, 'already_processed'))) {
        return
      }
      continue
    }
    if (!criteria.dry_run) {
      const daily = await dailyBudget(stepper)
      if (daily === 'stop' || daily === 'paused') return
      if (daily === 'exhausted') {
        await finish(stepper, 'succeeded', null, true)
        return
      }
    }
    if (processedThisTick >= t.deps.config.huntStartupsPerTick) return
    if (candidate.attempts >= MAX_STARTUP_ATTEMPTS) {
      if (!t.budget.take('storage')) return
      const committed = await commit(stepper, candidate, 'send_failed', {
        detail: poisonDetail(candidate.slug),
      })
      if (!committed) return
      continue
    }
    if (!criteria.dry_run && (profile.resume === null || profile.senderAddress === '')) {
      await finish(stepper, 'failed', profile.resume === null ? RESUME_REQUIRED : SENDER_NOT_SET)
      return
    }
    const cost = criteria.dry_run
      ? { fetches: SCRAPE_FETCHES, cpu: CPU_UNITS.startup, storage: 6 }
      : {
          fetches: SCRAPE_FETCHES + 1,
          cpu: CPU_UNITS.startup + CPU_UNITS.send,
          storage: 8,
          sends: 1,
        }
    if (!t.budget.canAfford(cost)) return
    t.budget.takeAll({ fetches: SCRAPE_FETCHES, cpu: CPU_UNITS.startup, storage: 6 })

    const processed = await processCandidate(stepper, candidate, profile)
    if (processed === 'stop') return
    if (processed === 'skipped') continue
    processedThisTick += 1
    if (processed === 'recorded') window.existing.add(candidate.slug)
  }
}

async function recordStepError(stepper: Stepper, error: unknown): Promise<void> {
  const { t, repo, run, token } = stepper
  const message = errorMessage(error)
  stepper.summary.errors += 1
  t.summary.errors.push({ step: 'hunt', message: clip(message, 500) })
  t.deps.log.error('hunt.step_error', { run_id: run.id, cursor: stepper.state.cursor, error })
  try {
    await repo.stepError(run.id, token, message, t.deps.clock.now())
    stepper.state.stepErrors += 1
    if (stepper.state.stepErrors >= MAX_STEP_ERRORS) {
      await finish(stepper, 'failed', `repository error: ${message}`)
    }
  } catch (inner) {
    t.deps.log.error('hunt.step_error_unrecorded', { run_id: run.id, error: inner })
  }
}

export const huntTickStep: TickStep = {
  name: 'hunt',
  cleanupOnly: false,
  run: async (t) => {
    const summary: StepSummary = { claimed: 0, prepared: 0, committed: 0, fetches: 0, errors: 0 }
    t.summary.steps.hunt = summary
    // The lease claim and its release.
    if (!t.budget.take('storage', 2)) return
    const repo = huntRepo(t.deps.db)
    const token = t.deps.ids.newId('lease')
    const run = await repo.claimLease(token, t.now + HUNT_LEASE_MS, t.now)
    if (run === null) {
      t.budget.refund('storage', 1)
      return
    }
    summary.claimed = 1
    const fetchesBefore = t.budget.left('fetches')
    const stepper: Stepper = {
      t,
      repo,
      run,
      token,
      criteria: parseCriteria(run),
      state: stateOf(run),
      summary,
    }
    try {
      if (run.status === 'preparing') {
        if (!t.budget.canAfford(PREPARE_COST)) return
        t.budget.takeAll({ cpu: PREPARE_COST.cpu, storage: PREPARE_COST.storage })
        await prepareClaimedRun(t.deps, t.budget, run, token, t.now)
        summary.prepared = 1
        return
      }
      await advance(stepper)
    } catch (error) {
      await recordStepError(stepper, error)
    } finally {
      await repo.releaseLease(run.id, token)
      summary.fetches = fetchesBefore - t.budget.left('fetches')
      t.deps.log.info('hunt.step', {
        run_id: run.id,
        cursor: stepper.state.cursor,
        committed: summary.committed,
        fetches_used: summary.fetches,
        ...stepper.state.report,
      })
    }
  },
}
