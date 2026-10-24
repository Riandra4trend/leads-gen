import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TickContext, TickStep } from '../../src/contracts/scheduler'
import { createDeps } from '../../src/deps'
import { auditStatement } from '../../src/lib/audit'
import { DAY_MS } from '../../src/lib/time'
import { isCleanupMinute, runTick, TICK_STEPS } from '../../src/scheduler/tick'
import { insertSession, seedUser } from '../support/auth'
import { fixedClock, type FixedClock } from '../support/clock'
import { countRows, resetDb } from '../support/db'
import { sequentialIds } from '../support/ids'
import { makeWorker } from '../support/worker'

const MINUTE = 60_000
const NORMAL_MINUTE = Date.UTC(2026, 9, 25, 9, 8)
const CLEANUP_MINUTE = Date.UTC(2026, 9, 25, 9, 7)

let clock: FixedClock

function recordingSteps(log: string[], failing: string | null = null): TickStep[] {
  return TICK_STEPS.map((step) => ({
    name: step.name,
    cleanupOnly: step.cleanupOnly,
    run: async (t: TickContext) => {
      log.push(step.name)
      t.summary.steps[step.name] = { ran: 1 }
      if (step.name === failing) throw new Error(`${step.name} broke`)
    },
  }))
}

async function tick(scheduledTime: number, steps?: TickStep[]) {
  clock.set(scheduledTime)
  const deps = createDeps(env, { clock, ids: sequentialIds() })
  const ctx = createExecutionContext()
  const summary = await runTick(
    createScheduledController({ scheduledTime, cron: '* * * * *' }),
    deps,
    ctx,
    steps,
  )
  await waitOnExecutionContext(ctx)
  return summary
}

type StateRow = {
  last_tick_started_at: number | null
  last_tick_finished_at: number | null
  last_tick_summary_json: string | null
  consecutive_tick_errors: number
}

function schedulerState() {
  return env.DB.prepare(
    'SELECT last_tick_started_at, last_tick_finished_at, last_tick_summary_json, consecutive_tick_errors FROM scheduler_state WHERE id = 1',
  ).first<StateRow>()
}

describe('scheduler tick', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    clock = fixedClock(NORMAL_MINUTE)
  })

  it('runs the steps in the fixed order', () => {
    expect(TICK_STEPS.map((step) => [step.name, step.cleanupOnly])).toEqual([
      ['sweep', false],
      ['campaigns', false],
      ['dispatch', false],
      ['hunt', false],
      ['core_cleanup', true],
      ['mail_cleanup', true],
      ['leads_cleanup', true],
    ])
  })

  it('runs cleanup steps only when minute % 15 == 7', async () => {
    const normal: string[] = []
    await tick(NORMAL_MINUTE, recordingSteps(normal))
    expect(normal).toEqual(['sweep', 'campaigns', 'dispatch', 'hunt'])

    const cleanup: string[] = []
    await tick(CLEANUP_MINUTE, recordingSteps(cleanup))
    expect(cleanup).toEqual(TICK_STEPS.map((step) => step.name))

    const minutes = Array.from({ length: 60 }, (_, minute) => minute).filter((minute) =>
      isCleanupMinute(Date.UTC(2026, 9, 25, 9, minute)),
    )
    expect(minutes).toEqual([7, 22, 37, 52])
  })

  it('skips when another tick holds the lease', async () => {
    await env.DB.prepare(
      "INSERT INTO scheduler_leases (name, holder, acquired_at, expires_at) VALUES ('tick', 'tick_other', ?1, ?2)",
    )
      .bind(NORMAL_MINUTE - 10_000, NORMAL_MINUTE + 45_000)
      .run()
    const ran: string[] = []
    expect(await tick(NORMAL_MINUTE, recordingSteps(ran))).toBeNull()
    expect(ran).toEqual([])
    expect((await schedulerState())?.last_tick_started_at).toBeNull()
  })

  it('takes over an expired lease and releases it at the end', async () => {
    await env.DB.prepare(
      "INSERT INTO scheduler_leases (name, holder, acquired_at, expires_at) VALUES ('tick', 'tick_dead', ?1, ?2)",
    )
      .bind(NORMAL_MINUTE - 120_000, NORMAL_MINUTE - 65_000)
      .run()
    expect(await tick(NORMAL_MINUTE, recordingSteps([]))).not.toBeNull()
    const lease = await env.DB.prepare(
      "SELECT holder, expires_at FROM scheduler_leases WHERE name = 'tick'",
    ).first<{
      holder: string
      expires_at: number
    }>()
    expect(lease).toEqual({ holder: 'tick_000001', expires_at: 0 })
    expect(await tick(NORMAL_MINUTE + MINUTE, recordingSteps([]))).not.toBeNull()
  })

  it('keeps running later steps after a failure and records it', async () => {
    const ran: string[] = []
    const summary = await tick(CLEANUP_MINUTE, recordingSteps(ran, 'dispatch'))
    expect(ran).toEqual(TICK_STEPS.map((step) => step.name))
    expect(summary?.errors).toEqual([{ step: 'dispatch', message: 'dispatch broke' }])
    expect((await schedulerState())?.consecutive_tick_errors).toBe(1)
    await tick(NORMAL_MINUTE + MINUTE, recordingSteps([], 'hunt'))
    expect((await schedulerState())?.consecutive_tick_errors).toBe(2)
    await tick(NORMAL_MINUTE + 2 * MINUTE, recordingSteps([]))
    expect((await schedulerState())?.consecutive_tick_errors).toBe(0)
  })

  it('writes the heartbeat and the summary JSON with the remaining budget', async () => {
    await tick(NORMAL_MINUTE, recordingSteps([]))
    const state = await schedulerState()
    expect(state?.last_tick_started_at).toBe(NORMAL_MINUTE)
    expect(state?.last_tick_finished_at).toBe(NORMAL_MINUTE)
    const summary = JSON.parse(state?.last_tick_summary_json ?? '{}')
    expect(summary).toEqual({
      steps: {
        sweep: { ran: 1 },
        campaigns: { ran: 1 },
        dispatch: { ran: 1 },
        hunt: { ran: 1 },
        tick: { duration_ms: 0, fetches_left: 40, storage_left: 37, sends_left: 5, cpu_left: 15 },
      },
      errors: [],
    })
  })

  it('runs the real core cleanup with bounded deletes on a cleanup tick', async () => {
    const user = await seedUser(env.DB, { email: 'riandra@weaveward.com', now: CLEANUP_MINUTE })
    await insertSession(env.DB, user.id, {
      now: CLEANUP_MINUTE - 10 * DAY_MS,
      expiresAt: CLEANUP_MINUTE - DAY_MS,
    })
    const live = await insertSession(env.DB, user.id, { now: CLEANUP_MINUTE })
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO auth_failures (kind, email, ip_key, created_at) VALUES ('login', 'a@b.co', 'x', ?1), ('login', 'a@b.co', 'x', ?2)",
      ).bind(CLEANUP_MINUTE - 2 * DAY_MS, CLEANUP_MINUTE - 60_000),
      auditStatement(env.DB, {
        at: CLEANUP_MINUTE - 400 * DAY_MS,
        actor: { type: 'system' },
        action: 'mail.paused',
        summary: 'old',
      }),
      auditStatement(env.DB, {
        at: CLEANUP_MINUTE - DAY_MS,
        actor: { type: 'system' },
        action: 'mail.paused',
        summary: 'recent',
      }),
      env.DB.prepare(
        "INSERT INTO daily_counters (day, name, value) VALUES ('2026-10-01', 'kv_writes', 3), ('2026-10-20', 'kv_writes', 4)",
      ),
    ])
    const summary = await tick(CLEANUP_MINUTE)
    expect(summary?.steps.core_cleanup).toEqual({
      sessions: 1,
      auth_failures: 1,
      audit_log: 1,
      daily_counters: 1,
    })
    expect(await countRows(env.DB, 'sessions')).toBe(1)
    const remaining = await env.DB.prepare('SELECT id FROM sessions').first<{ id: string }>()
    expect(remaining?.id).toBe(live.sessionId)
    expect(await countRows(env.DB, 'audit_log')).toBe(1)
  })

  it('is wired to the scheduled() entry point', async () => {
    clock.set(NORMAL_MINUTE)
    await makeWorker({ clock }).scheduled(NORMAL_MINUTE)
    const state = await schedulerState()
    expect(state?.last_tick_finished_at).toBe(NORMAL_MINUTE)
    expect(JSON.parse(state?.last_tick_summary_json ?? '{}').errors).toEqual([])
  })
})
