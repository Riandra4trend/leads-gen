import type { BaseDeps } from '../deps'
import { guardedAuditStatement } from '../lib/audit'
import { huntRepo, type HuntStatus } from './hunt-repo'
import type { HuntCriteria, HuntReport } from './types'

export const HUNT_LEASE_MS = 240_000

export type FinishInput = {
  runId: string
  token: string
  criteria: HuntCriteria
  report: HuntReport
  status: Extract<HuntStatus, 'succeeded' | 'failed'>
  error: string | null
  now: number
}

function summaryOf(input: FinishInput): string {
  const where = `Auto hunt on ${input.criteria.batch}${input.criteria.dry_run ? ' (dry run)' : ''}`
  if (input.status === 'failed') return `${where} failed: ${input.error ?? 'unknown error'}`
  const report = input.report
  return (
    `${where} finished: ${report.applied} applied, ${report.previewed} previewed, ` +
    `${report.skipped_no_website} without website, ${report.no_contact} without contact, ` +
    `${report.send_failed} failed${report.daily_limit_reached ? ', daily limit reached' : ''}`
  )
}

// Ends the run under its lease, with the audit row in the same batch (written only if the finish
// itself applied). Returns false when the lease was already lost.
export async function finishRun(
  deps: Pick<BaseDeps, 'db' | 'log'>,
  input: FinishInput,
): Promise<boolean> {
  const db = deps.db
  const [, finish] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: input.now,
        actor: { type: 'system' },
        action: 'outreach.hunt_finished',
        subjectType: 'hunt',
        subjectId: input.runId,
        summary: summaryOf(input),
        detail: {
          status: input.status,
          error: input.error,
          criteria: input.criteria,
          report: input.report,
        },
      },
      'EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?12 AND lease_token = ?13)',
      [input.runId, input.token],
    ),
    huntRepo(db).finishStatement(
      input.runId,
      input.token,
      input.status,
      input.now,
      input.error,
      input.report.daily_limit_reached,
    ),
  ])
  const finished = (finish.meta.changes ?? 0) === 1
  deps.log.info('hunt.finished', {
    run_id: input.runId,
    status: input.status,
    finished,
    ...input.report,
  })
  return finished
}
