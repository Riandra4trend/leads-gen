import type { SendOutcome } from '../contracts/mail'
import type { TickStep } from '../contracts/scheduler'
import { CPU_UNITS, type Budget } from '../lib/budget'
import { utcDay } from '../lib/time'
import { mailerReady } from './api-helpers'
import { claimDue, sweepExpiredLeasesStatement } from './claims'
import { runMailCleanup } from './cleanup'
import { runCampaignStep } from './materialize'

export const DISPATCH_GATE_SQL = `SELECT
  (SELECT mail_paused_until FROM scheduler_state WHERE id = 1) AS mail_paused_until,
  (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?1) AS sent_today,
  (SELECT COALESCE(daily_send_cap, ?2) FROM app_config WHERE id = 1) AS daily_cap`

type DispatchGate = { mail_paused_until: number | null; sent_today: number; daily_cap: number }

// 7.3: one claim query plus two queries per send must fit, as must one fetch, one send and its CPU.
export function claimLimit(budget: Budget): number {
  return Math.max(
    0,
    Math.min(
      budget.left('sends'),
      budget.left('fetches'),
      Math.floor((budget.left('storage') - 1) / 2),
      Math.floor(budget.left('cpu') / CPU_UNITS.send),
    ),
  )
}

export const sweepStep: TickStep = {
  name: 'sweep',
  cleanupOnly: false,
  run: async (t) => {
    if (!t.budget.take('storage')) return
    const result = await sweepExpiredLeasesStatement(t.deps.db, t.now).run()
    const requeued = result.meta.changes ?? 0
    t.summary.steps.sweep = { requeued }
    if (requeued > 0) t.deps.log.warn('send.leases_swept', { tick_id: t.tickId, count: requeued })
  },
}

export const campaignStep: TickStep = {
  name: 'campaigns',
  cleanupOnly: false,
  run: runCampaignStep,
}

export const dispatchStep: TickStep = {
  name: 'dispatch',
  cleanupOnly: false,
  run: async (t) => {
    const { deps, budget } = t
    const counts: Record<SendOutcome['state'] | 'claimed', number> = {
      claimed: 0,
      sent: 0,
      queued: 0,
      failed: 0,
      cap_reached: 0,
    }
    t.summary.steps.dispatch = counts
    if (!mailerReady(deps)) {
      t.summary.steps.dispatch = { ...counts, not_configured: 1 }
      return
    }
    if (!budget.take('storage')) return
    const gate = await deps.db
      .prepare(DISPATCH_GATE_SQL)
      .bind(utcDay(t.now), deps.config.dailySendCapDefault)
      .first<DispatchGate>()
    if (gate !== null && gate.mail_paused_until !== null && gate.mail_paused_until > t.now) {
      t.summary.steps.dispatch = { ...counts, paused: 1 }
      return
    }
    const limit = claimLimit(budget)
    if (limit === 0 || !budget.take('storage')) return
    const leaseToken = deps.ids.newId('lease')
    const capOpen = gate === null || gate.daily_cap - gate.sent_today > 0
    const { results } = await claimDue(deps.db, { leaseToken, now: t.now, limit, capOpen })
    counts.claimed = results.length
    for (const row of results) {
      const outcome = await deps.pipeline.dispatchClaimed(row.id, leaseToken, budget)
      counts[outcome.state] += 1
    }
  },
}

export const mailCleanupStep: TickStep = {
  name: 'mail_cleanup',
  cleanupOnly: true,
  run: runMailCleanup,
}
