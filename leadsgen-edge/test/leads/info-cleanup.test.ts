import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { createDeps } from '../../src/deps'
import { leadsCleanupStep } from '../../src/leads/cleanup'
import { DIRECTORY_STALE_MAX_MS, storeBatchesStatements } from '../../src/leads/directory-store'
import { createLeadsInfo } from '../../src/leads/info'
import { runTick } from '../../src/scheduler/tick'
import { fixedClock } from '../support/clock'
import { countingDb } from '../support/counting-db'
import { countRows, resetDb } from '../support/db'
import { sequentialIds } from '../support/ids'
import { testEnv } from '../support/worker'
import { MAIL_FAKES, rustStartup, setupProfile, storeBatch } from './support'

const db = env.DB

beforeEach(async () => {
  await resetDb(db)
})

describe('LeadsInfo.settingsCore', () => {
  it('reports an empty profile', async () => {
    const info = createLeadsInfo(createDeps(testEnv(), MAIL_FAKES))
    expect(await info.settingsCore()).toEqual({
      senderDisplay: '',
      senderSet: false,
      resumeLoaded: false,
      huntRunning: false,
      outreachDailyLimit: 20,
    })
  })

  it('reads the profile and the active hunt in one D1 query', async () => {
    await setupProfile(db, { dailyLimit: 7, senderName: 'Riandra "R" Diva' })
    await db
      .prepare(
        `INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, created_at, updated_at)
         VALUES ('hnt_1', 'preparing', 1, '{}', 1, 1, 1)`,
      )
      .run()
    const counting = countingDb(db)
    const info = createLeadsInfo({ ...createDeps(testEnv(), MAIL_FAKES), db: counting.db })
    expect(await info.settingsCore()).toEqual({
      senderDisplay: '"Riandra \\"R\\" Diva" <riandradiva@weaveward.com>',
      senderSet: true,
      resumeLoaded: true,
      huntRunning: true,
      outreachDailyLimit: 7,
    })
    expect(counting.count()).toBe(1)
  })
})

describe('leadsCleanupStep', () => {
  const NOW = Date.UTC(2026, 9, 25, 9, 7)

  async function runs(): Promise<string[]> {
    const rows = await db
      .prepare('SELECT id FROM hunt_runs ORDER BY created_at')
      .all<{ id: string }>()
    return rows.results.map((row) => row.id)
  }

  async function tick(scheduledTime: number) {
    const clock = fixedClock(scheduledTime)
    const ctx = createExecutionContext()
    const summary = await runTick(
      createScheduledController({ scheduledTime, cron: '* * * * *' }),
      createDeps(testEnv(), { ...MAIL_FAKES, clock, ids: sequentialIds() }),
      ctx,
      [leadsCleanupStep],
    )
    await waitOnExecutionContext(ctx)
    return summary
  }

  beforeEach(async () => {
    await db
      .prepare(
        `INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, created_at, updated_at)
         VALUES ('hnt_active', 'preparing', 1, '{}', 1, 0, 0)`,
      )
      .run()
    for (let index = 1; index <= 25; index += 1) {
      await db
        .prepare(
          `INSERT INTO hunt_runs (id, status, criteria_json, dry_run, discovered, created_at, finished_at, updated_at)
           VALUES (?1, 'succeeded', '{}', 1, 0, ?2, ?2, ?2)`,
        )
        .bind(`hnt_${String(index).padStart(2, '0')}`, index)
        .run()
    }
    await db
      .prepare(
        `INSERT INTO hunt_candidates (run_id, position, slug, company_name, startup_json)
         VALUES ('hnt_01', 0, 'a', 'A', '{}')`,
      )
      .run()
    await storeBatch(
      db,
      'winter-2020',
      [rustStartup('old', null)],
      NOW - DIRECTORY_STALE_MAX_MS - 1,
    )
    await storeBatch(db, 'winter-2024', [rustStartup('fresh', null)], NOW - 1000)
    await db.batch(storeBatchesStatements(db, [{ slug: 'x-2020', name: 'X', count: 1 }], 1))
  })

  it('keeps the newest 20 finished runs and the active one, and drops stale batches', async () => {
    const summary = await tick(NOW)
    // D1 counts the cascaded candidate row in the DELETE's changes, so 5 runs report as 6.
    expect(summary?.steps.leads_cleanup).toEqual({
      hunt_runs: 6,
      yc_companies: 1,
      directory_syncs: 1,
    })
    const kept = await runs()
    expect(kept).toHaveLength(21)
    expect(kept[0]).toBe('hnt_active')
    expect(kept).not.toContain('hnt_05')
    expect(kept).toContain('hnt_06')
    expect(await countRows(db, 'hunt_candidates')).toBe(0)
    const companies = await db.prepare('SELECT batch_slug FROM yc_companies').all()
    expect(companies.results).toEqual([{ batch_slug: 'winter-2024' }])
    const syncs = await db.prepare('SELECT key FROM directory_syncs ORDER BY key').all()
    expect(syncs.results).toEqual([{ key: 'batch:winter-2024' }, { key: 'meta' }])
  })

  it('runs only on cleanup minutes', async () => {
    await tick(NOW + 60_000)
    expect(await countRows(db, 'hunt_runs')).toBe(26)
  })
})
