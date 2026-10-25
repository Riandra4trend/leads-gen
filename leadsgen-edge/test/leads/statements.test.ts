import { describe, expect, it } from 'vitest'
import {
  CLEANUP_LEADS_DIRECTORY_SQL,
  CLEANUP_LEADS_RUNS_SQL,
  CLEANUP_LEADS_SYNCS_SQL,
} from '../../src/leads/cleanup'
import { exploreSql } from '../../src/leads/directory-store'
import {
  candidateInsertSql,
  HUNT_CANCEL_SQL,
  HUNT_CANDIDATE_ATTEMPT_SQL,
  HUNT_CANDIDATE_CLAIM_SQL,
  HUNT_CANDIDATE_REVERT_SQL,
  HUNT_CLAIM_LEASE_SQL,
  HUNT_COMMIT_ADVANCE_SQL,
  HUNT_COMMIT_APPLICATION_SQL,
  HUNT_COMMIT_CANDIDATE_SQL,
  HUNT_COMMIT_EVENT_SQL,
  HUNT_EVENTS_FOR_RUN_SQL,
  HUNT_EXISTING_SQL,
  HUNT_FINISH_SQL,
  HUNT_LATEST_SQL,
  HUNT_MARK_RUNNING_SQL,
  HUNT_PREPARE_ATTEMPT_SQL,
  HUNT_RELEASE_LEASE_SQL,
  HUNT_REMAINING_SQL,
  HUNT_START_SQL,
  HUNT_STEP_ERROR_SQL,
  HUNT_WINDOW_SQL,
} from '../../src/leads/hunt-repo'
import { HOOK_OUTREACH_APPLIED_SQL } from '../../src/leads/send-hooks'
import {
  APPLICATIONS_COUNT_APPLIED_TODAY_SQL,
  APPLICATIONS_RESET_SQL,
  APPLICATIONS_UPSERT_SQL,
} from '../../src/leads/tracker-repo'
import { normalizeSql, STATEMENTS } from './support'

describe('lead-gen runtime SQL equals the validated statements (final/statements.sql)', () => {
  const explore = exploreSql(0, 'name:desc')
  it.each([
    ['applications_upsert', APPLICATIONS_UPSERT_SQL],
    ['applications_count_applied_today', APPLICATIONS_COUNT_APPLIED_TODAY_SQL],
    ['applications_reset', APPLICATIONS_RESET_SQL],
    ['hook_outreach_applied', HOOK_OUTREACH_APPLIED_SQL],
    ['hunt_start', HUNT_START_SQL],
    ['hunt_claim_lease', HUNT_CLAIM_LEASE_SQL],
    ['hunt_prepare_attempt', HUNT_PREPARE_ATTEMPT_SQL],
    ['hunt_insert_candidates', candidateInsertSql(2)],
    ['hunt_mark_running', HUNT_MARK_RUNNING_SQL],
    ['hunt_candidate_attempt', HUNT_CANDIDATE_ATTEMPT_SQL],
    ['hunt_candidate_claim', HUNT_CANDIDATE_CLAIM_SQL],
    ['hunt_candidate_revert', HUNT_CANDIDATE_REVERT_SQL],
    ['hunt_commit_advance', HUNT_COMMIT_ADVANCE_SQL],
    ['hunt_commit_event', HUNT_COMMIT_EVENT_SQL],
    ['hunt_commit_candidate', HUNT_COMMIT_CANDIDATE_SQL],
    ['hunt_commit_application', HUNT_COMMIT_APPLICATION_SQL],
    ['hunt_step_error', HUNT_STEP_ERROR_SQL],
    ['hunt_release_lease', HUNT_RELEASE_LEASE_SQL],
    ['hunt_finish', HUNT_FINISH_SQL],
    ['hunt_cancel', HUNT_CANCEL_SQL],
    ['hunt_remaining', HUNT_REMAINING_SQL],
    ['hunt_window', HUNT_WINDOW_SQL],
    ['hunt_existing', HUNT_EXISTING_SQL],
    ['hunt_latest', HUNT_LATEST_SQL],
    ['hunt_events_for_run', HUNT_EVENTS_FOR_RUN_SQL],
    ['cleanup_leads_runs', CLEANUP_LEADS_RUNS_SQL],
    ['cleanup_leads_directory', CLEANUP_LEADS_DIRECTORY_SQL],
    ['cleanup_leads_syncs', CLEANUP_LEADS_SYNCS_SQL],
    ['explore_totals', exploreSql(1, 'none').totals],
    ['explore_visible_total', explore.visibleTotal],
    ['explore_page', explore.page],
  ])('%s', (name, sql) => {
    expect(STATEMENTS[name], name).toBeDefined()
    expect(normalizeSql(sql)).toBe(normalizeSql(STATEMENTS[name]))
  })

  it('chunks candidate inserts at 20 rows (81 bound parameters)', () => {
    const sql = candidateInsertSql(20)
    expect(
      sql
        .match(/\?(\d+)/g)
        ?.map((parameter) => Number(parameter.slice(1)))
        .sort((a, b) => b - a)[0],
    ).toBe(81)
  })
})
