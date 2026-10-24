import type { TickContext, TickStep, TickSummary } from '../contracts/scheduler'
import type { Deps } from '../deps'
import { leadsCleanupStep } from '../leads/cleanup'
import { huntTickStep } from '../leads/hunt-step'
import { createBudget, CPU_UNITS, TICK_LIMITS, type Budget } from '../lib/budget'
import { errorMessage } from '../lib/errors'
import { campaignStep, dispatchStep, mailCleanupStep, sweepStep } from '../mail/steps'
import { coreCleanupStep } from './core-cleanup'
import { heartbeatFinish, heartbeatStart } from './heartbeat'
import { acquireTickLease, releaseTickLease } from './leases'

export const TICK_STEPS: readonly TickStep[] = [
  sweepStep,
  campaignStep,
  dispatchStep,
  huntTickStep,
  coreCleanupStep,
  mailCleanupStep,
  leadsCleanupStep,
]

// Lease acquire, heartbeat start and the final heartbeat-plus-release batch are charged up front.
const FRAME_STORAGE_OPS = 3

export function isCleanupMinute(scheduledTime: number): boolean {
  return new Date(scheduledTime).getUTCMinutes() % 15 === 7
}

function budgetLeft(budget: Budget): Record<string, number> {
  return {
    fetches_left: budget.left('fetches'),
    storage_left: budget.left('storage'),
    sends_left: budget.left('sends'),
    cpu_left: budget.left('cpu'),
  }
}

export async function runTick(
  controller: ScheduledController,
  deps: Deps,
  ctx: ExecutionContext,
  steps: readonly TickStep[] = TICK_STEPS,
): Promise<TickSummary | null> {
  const now = deps.clock.now()
  const tickId = deps.ids.newId('tick')
  const log = deps.log.child({ tick_id: tickId })

  if (!(await acquireTickLease(deps.db, tickId, now))) {
    log.info('tick.skipped_overlap', { scheduled_time: controller.scheduledTime })
    return null
  }

  const summary: TickSummary = { steps: {}, errors: [] }
  const budget = createBudget({ ...TICK_LIMITS, sends: deps.config.sendPerTick }, deps.clock)
  budget.takeAll({ storage: FRAME_STORAGE_OPS, cpu: CPU_UNITS.tick })
  const isCleanupTick = isCleanupMinute(controller.scheduledTime)
  const tick: TickContext = { deps, ctx, now, tickId, budget, summary, isCleanupTick }

  try {
    await heartbeatStart(deps.db, now)
    log.info('tick.started', { cleanup: isCleanupTick })
    for (const step of steps) {
      if (step.cleanupOnly && !isCleanupTick) continue
      try {
        await step.run(tick)
      } catch (error) {
        summary.errors.push({ step: step.name, message: errorMessage(error).slice(0, 500) })
        log.error('tick.step_failed', { step: step.name, error })
      }
    }
  } finally {
    const finishedAt = deps.clock.now()
    summary.steps.tick = { duration_ms: finishedAt - now, ...budgetLeft(budget) }
    await deps.db.batch([
      heartbeatFinish(deps.db, finishedAt, summary),
      releaseTickLease(deps.db, tickId),
    ])
    log.info('tick.finished', { errors: summary.errors.length, ...budgetLeft(budget) })
  }
  return summary
}
