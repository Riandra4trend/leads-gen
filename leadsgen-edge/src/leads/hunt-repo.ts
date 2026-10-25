import { firstChanges } from '../lib/d1'
import { clip } from './text'
import {
  outcomeOf,
  type Contact,
  type EmailPreview,
  type HuntCriteria,
  type HuntEvent,
  type HuntOutcomeKind,
  type HuntReport,
  type HuntRun,
  type NewApplication,
  type Startup,
} from './types'

export const HUNT_START_SQL = `INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, limit_count, created_by,
  created_at, updated_at)
VALUES (?1, 'preparing', 1, ?2, ?3, ?4, ?5, ?6, ?6)`

export const HUNT_CLAIM_LEASE_SQL = `UPDATE hunt_runs SET lease_token = ?1, lease_expires_at = ?2, updated_at = ?3
WHERE active_slot = 1 AND (lease_expires_at IS NULL OR lease_expires_at < ?3)
RETURNING *`

export const HUNT_PREPARE_ATTEMPT_SQL = `UPDATE hunt_runs SET prepare_attempts = prepare_attempts + 1, updated_at = ?3
WHERE id = ?1 AND lease_token = ?2 AND status = 'preparing'`

export const HUNT_MARK_RUNNING_SQL = `UPDATE hunt_runs
SET status = 'running', discovered = ?3, started_at = ?4, cursor = 0, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2 AND status = 'preparing'`

export const HUNT_CANDIDATE_ATTEMPT_SQL = `UPDATE hunt_candidates SET attempts = attempts + 1
WHERE run_id = ?1 AND position = ?3 AND state = 'pending'
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3)`

export const HUNT_CANDIDATE_CLAIM_SQL = `UPDATE hunt_candidates SET state = 'sending', message_id = ?4, contact_json = ?5, email_json = ?6
WHERE run_id = ?1 AND position = ?3 AND state = 'pending'
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3)`

export const HUNT_CANDIDATE_REVERT_SQL = `UPDATE hunt_candidates SET state = 'pending', message_id = NULL, contact_json = NULL, email_json = NULL
WHERE run_id = ?1 AND position = ?3 AND state = 'sending'
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3)`

export const HUNT_COMMIT_ADVANCE_SQL = `UPDATE hunt_runs
SET cursor = cursor + 1,
    already_processed = already_processed + (?4 = 'already_processed'),
    skipped_no_website = skipped_no_website + (?4 = 'skipped_no_website'),
    no_contact = no_contact + (?4 = 'no_contact'),
    previewed = previewed + (?4 = 'previewed'),
    applied = applied + (?4 = 'applied'),
    send_failed = send_failed + (?4 = 'send_failed'),
    processed = processed + (?4 <> 'already_processed'),
    step_errors = 0, updated_at = ?5
WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3`

export const HUNT_COMMIT_EVENT_SQL = `INSERT INTO hunt_events (run_id, position, slug, company_name, outcome_kind, outcome_detail,
  contact_json, email_json, created_at)
SELECT ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
WHERE EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3 + 1)
ON CONFLICT (run_id, position) DO NOTHING`

export const HUNT_COMMIT_CANDIDATE_SQL = `UPDATE hunt_candidates SET state = 'done'
WHERE run_id = ?1 AND position = ?3
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3 + 1)`

export const HUNT_COMMIT_APPLICATION_SQL = `INSERT INTO applications (yc_slug, company_name, website, contact_email, status)
SELECT ?4, ?5, ?6, NULL, ?7
WHERE EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3 + 1)
ON CONFLICT (yc_slug) DO UPDATE SET company_name = excluded.company_name, website = excluded.website,
  contact_email = excluded.contact_email, status = excluded.status, applied_at = CURRENT_TIMESTAMP`

export const HUNT_STEP_ERROR_SQL = `UPDATE hunt_runs SET step_errors = step_errors + 1, last_step_error = ?3, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2`

export const HUNT_RELEASE_LEASE_SQL = `UPDATE hunt_runs SET lease_token = NULL, lease_expires_at = NULL WHERE id = ?1 AND lease_token = ?2`

export const HUNT_FINISH_SQL = `UPDATE hunt_runs
SET status = ?3, active_slot = NULL, finished_at = ?4, error = ?5, daily_limit_reached = ?6,
    lease_token = NULL, lease_expires_at = NULL, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2`

export const HUNT_CANCEL_SQL = `UPDATE hunt_runs
SET status = 'canceled', active_slot = NULL, finished_at = ?1, error = 'hunt canceled',
    lease_token = NULL, lease_expires_at = NULL, updated_at = ?1
WHERE active_slot = 1
RETURNING id`

export const HUNT_REMAINING_SQL = `SELECT
  (SELECT COUNT(*) FROM applications WHERE status = 'APPLIED' AND date(applied_at) = ?1) AS applied_today,
  (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?1) AS sent_today,
  (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?1 AND kind IN ('outreach', 'hunt'))
    AS outreach_today,
  (SELECT COALESCE(daily_send_cap, ?2) FROM app_config WHERE id = 1) AS daily_cap,
  (SELECT daily_limit FROM outreach_profile WHERE id = 1) AS daily_limit,
  (SELECT mail_paused_until FROM scheduler_state WHERE id = 1) AS mail_paused_until`

export const HUNT_WINDOW_SQL = `SELECT position, slug, company_name, startup_json, state, attempts, message_id, contact_json, email_json
FROM hunt_candidates WHERE run_id = ?1 AND position >= ?2 ORDER BY position LIMIT 50`

export const HUNT_EXISTING_SQL = `SELECT yc_slug FROM applications WHERE yc_slug IN (SELECT value FROM json_each(?1))`

export const HUNT_LATEST_SQL = `SELECT * FROM hunt_runs ORDER BY active_slot IS NULL, created_at DESC LIMIT 1`

export const HUNT_EVENTS_FOR_RUN_SQL = `SELECT position, slug, company_name, outcome_kind, outcome_detail, contact_json, email_json
FROM hunt_events WHERE run_id = ?1 ORDER BY position`

// Prepare inserts candidates in the same batch that marks the run running; this guarded delete
// first clears rows a stale stepper may have left behind, so a retried prepare never collides.
export const HUNT_CLEAR_CANDIDATES_SQL = `DELETE FROM hunt_candidates
WHERE run_id = ?1 AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND status = 'preparing')`

export const CANDIDATE_ROWS_PER_STATEMENT = 20
export const HUNT_TEXT_MAX = 2000

export type HuntStatus = 'preparing' | 'running' | 'succeeded' | 'failed' | 'canceled'

export type HuntRunRow = {
  id: string
  status: HuntStatus
  active_slot: number | null
  criteria_json: string
  dry_run: number
  limit_count: number | null
  discovered: number | null
  cursor: number
  processed: number
  already_processed: number
  skipped_no_website: number
  no_contact: number
  previewed: number
  applied: number
  send_failed: number
  daily_limit_reached: number
  error: string | null
  lease_token: string | null
  lease_expires_at: number | null
  prepare_attempts: number
  step_errors: number
  last_step_error: string | null
  created_by: string | null
  created_at: number
  started_at: number | null
  finished_at: number | null
  updated_at: number
}

export type CandidateState = 'pending' | 'sending' | 'done'

export type CandidateRow = {
  position: number
  slug: string
  company_name: string
  startup_json: string
  state: CandidateState
  attempts: number
  message_id: string | null
  contact_json: string | null
  email_json: string | null
}

export type HuntEventRow = {
  position: number
  slug: string
  company_name: string
  outcome_kind: HuntOutcomeKind
  outcome_detail: string | null
  contact_json: string | null
  email_json: string | null
}

export type HuntRemaining = {
  applied_today: number
  sent_today: number
  outreach_today: number
  daily_cap: number
  daily_limit: number
  mail_paused_until: number | null
}

export type CommitInput = {
  runId: string
  token: string
  position: number
  slug: string
  companyName: string
  kind: HuntOutcomeKind
  detail: string | null
  contact: Contact | null
  email: EmailPreview | null
  application: NewApplication | null
  updatedAt: number
}

export const EMPTY_HUNT_RUN: HuntRun = {
  running: false,
  criteria: null,
  discovered: null,
  events: [],
  report: null,
  error: null,
}

export function candidateInsertSql(rows: number): string {
  const values = Array.from({ length: rows }, (_, row) => {
    const first = 2 + row * 4
    return `(?1, ?${first}, ?${first + 1}, ?${first + 2}, ?${first + 3})`
  })
  return `INSERT INTO hunt_candidates (run_id, position, slug, company_name, startup_json)\nVALUES ${values.join(', ')}`
}

export function parseCriteria(run: HuntRunRow): HuntCriteria {
  return JSON.parse(run.criteria_json) as HuntCriteria
}

export function eventOf(row: HuntEventRow): HuntEvent {
  return {
    slug: row.slug,
    company_name: row.company_name,
    outcome: outcomeOf(row.outcome_kind, row.outcome_detail),
    contact: row.contact_json === null ? null : (JSON.parse(row.contact_json) as Contact),
    email: row.email_json === null ? null : (JSON.parse(row.email_json) as EmailPreview),
  }
}

export function reportOf(run: HuntRunRow): HuntReport {
  return {
    discovered: run.discovered ?? 0,
    already_processed: run.already_processed,
    skipped_no_website: run.skipped_no_website,
    no_contact: run.no_contact,
    previewed: run.previewed,
    applied: run.applied,
    send_failed: run.send_failed,
    daily_limit_reached: run.daily_limit_reached === 1,
  }
}

export function assembleHuntRun(run: HuntRunRow | null, events: readonly HuntEventRow[]): HuntRun {
  if (run === null) return { ...EMPTY_HUNT_RUN, events: [] }
  return {
    running: run.status === 'preparing' || run.status === 'running',
    criteria: parseCriteria(run),
    discovered: run.discovered,
    events: events.map(eventOf),
    report: run.status === 'succeeded' ? reportOf(run) : null,
    error: run.status === 'failed' || run.status === 'canceled' ? run.error : null,
  }
}

// Built only from what decides the HuntRun body: events and counters move with the cursor, and
// running, report and error change only with the status (a finished run never changes again). A
// timestamp would not do: prepare, finish and cancel can write the same millisecond as the lease
// claim a poller already saw, and that poller would then get 304 for a run that has ended.
export function etagOf(run: HuntRunRow): string {
  return `"${run.id}.${run.status}.${run.discovered ?? 'none'}.${run.cursor}"`
}

export function huntRepo(db: D1Database) {
  return {
    startStatement: (
      runId: string,
      criteria: HuntCriteria,
      createdBy: string | null,
      now: number,
    ): D1PreparedStatement =>
      db
        .prepare(HUNT_START_SQL)
        .bind(
          runId,
          JSON.stringify(criteria),
          criteria.dry_run ? 1 : 0,
          criteria.limit,
          createdBy,
          now,
        ),

    claimLease: (token: string, expiresAt: number, now: number) =>
      db.prepare(HUNT_CLAIM_LEASE_SQL).bind(token, expiresAt, now).first<HuntRunRow>(),

    prepareAttempt: async (runId: string, token: string, now: number) =>
      firstChanges(await db.prepare(HUNT_PREPARE_ATTEMPT_SQL).bind(runId, token, now).run()) === 1,

    // One batch: clear leftovers, insert candidates in chunks of 20 rows, mark the run running.
    storeCandidates: async (
      runId: string,
      token: string,
      startups: readonly Startup[],
      now: number,
    ) => {
      const statements: D1PreparedStatement[] = [
        db.prepare(HUNT_CLEAR_CANDIDATES_SQL).bind(runId, token),
      ]
      for (let start = 0; start < startups.length; start += CANDIDATE_ROWS_PER_STATEMENT) {
        const chunk = startups.slice(start, start + CANDIDATE_ROWS_PER_STATEMENT)
        const values = chunk.flatMap((startup, offset) => [
          start + offset,
          startup.slug,
          startup.name,
          JSON.stringify(startup),
        ])
        statements.push(db.prepare(candidateInsertSql(chunk.length)).bind(runId, ...values))
      }
      statements.push(db.prepare(HUNT_MARK_RUNNING_SQL).bind(runId, token, startups.length, now))
      const results = await db.batch(statements)
      return (results[results.length - 1].meta.changes ?? 0) === 1
    },

    window: async (runId: string, cursor: number) =>
      (await db.prepare(HUNT_WINDOW_SQL).bind(runId, cursor).all<CandidateRow>()).results,

    existing: async (slugs: readonly string[]): Promise<Set<string>> => {
      if (slugs.length === 0) return new Set()
      const result = await db
        .prepare(HUNT_EXISTING_SQL)
        .bind(JSON.stringify(slugs))
        .all<{ yc_slug: string }>()
      return new Set(result.results.map((row) => row.yc_slug))
    },

    remaining: async (day: string, capDefault: number) =>
      db.prepare(HUNT_REMAINING_SQL).bind(day, capDefault).first<HuntRemaining>(),

    candidateAttempt: async (runId: string, token: string, position: number) =>
      firstChanges(
        await db.prepare(HUNT_CANDIDATE_ATTEMPT_SQL).bind(runId, token, position).run(),
      ) === 1,

    candidateClaim: async (
      runId: string,
      token: string,
      position: number,
      messageId: string,
      contact: Contact,
      email: EmailPreview,
    ) =>
      firstChanges(
        await db
          .prepare(HUNT_CANDIDATE_CLAIM_SQL)
          .bind(runId, token, position, messageId, JSON.stringify(contact), JSON.stringify(email))
          .run(),
      ) === 1,

    candidateRevert: async (runId: string, token: string, position: number) =>
      firstChanges(
        await db.prepare(HUNT_CANDIDATE_REVERT_SQL).bind(runId, token, position).run(),
      ) === 1,

    // The first statement advances the cursor under the lease; every later one checks that this
    // batch is the one that advanced it, so a stale or replayed commit changes nothing.
    commit: async (input: CommitInput): Promise<boolean> => {
      const { runId, token, position } = input
      const statements = [
        db
          .prepare(HUNT_COMMIT_ADVANCE_SQL)
          .bind(runId, token, position, input.kind, input.updatedAt),
        db
          .prepare(HUNT_COMMIT_EVENT_SQL)
          .bind(
            runId,
            token,
            position,
            input.slug,
            input.companyName,
            input.kind,
            input.detail === null ? null : clip(input.detail, HUNT_TEXT_MAX),
            input.contact === null ? null : JSON.stringify(input.contact),
            input.email === null ? null : JSON.stringify(input.email),
            input.updatedAt,
          ),
        db.prepare(HUNT_COMMIT_CANDIDATE_SQL).bind(runId, token, position),
      ]
      if (input.application !== null) {
        statements.push(
          db
            .prepare(HUNT_COMMIT_APPLICATION_SQL)
            .bind(
              runId,
              token,
              position,
              input.application.yc_slug,
              input.application.company_name,
              input.application.website,
              input.application.status,
            ),
        )
      }
      return firstChanges(await db.batch(statements)) === 1
    },

    stepError: async (runId: string, token: string, message: string, now: number) => {
      await db
        .prepare(HUNT_STEP_ERROR_SQL)
        .bind(runId, token, clip(message, HUNT_TEXT_MAX), now)
        .run()
    },

    releaseLease: async (runId: string, token: string) => {
      await db.prepare(HUNT_RELEASE_LEASE_SQL).bind(runId, token).run()
    },

    finishStatement: (
      runId: string,
      token: string,
      status: Extract<HuntStatus, 'succeeded' | 'failed'>,
      now: number,
      error: string | null,
      dailyLimitReached: boolean,
    ): D1PreparedStatement =>
      db
        .prepare(HUNT_FINISH_SQL)
        .bind(
          runId,
          token,
          status,
          now,
          error === null ? null : clip(error, HUNT_TEXT_MAX),
          dailyLimitReached ? 1 : 0,
        ),

    cancelStatement: (now: number): D1PreparedStatement => db.prepare(HUNT_CANCEL_SQL).bind(now),

    latest: () => db.prepare(HUNT_LATEST_SQL).first<HuntRunRow>(),

    eventsFor: async (runId: string) =>
      (await db.prepare(HUNT_EVENTS_FOR_RUN_SQL).bind(runId).all<HuntEventRow>()).results,
  }
}

export type HuntRepo = ReturnType<typeof huntRepo>
