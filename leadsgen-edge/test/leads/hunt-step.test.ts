import { createExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TickContext } from '../../src/contracts/scheduler'
import { createDeps } from '../../src/deps'
import { runHuntInMemory } from '../../src/leads/hunt-core'
import { huntTickStep } from '../../src/leads/hunt-step'
import type { HuntCriteria, HuntEvent, HuntReport, HuntRun } from '../../src/leads/types'
import { createBudget, TICK_LIMITS } from '../../src/lib/budget'
import type { SeededUser } from '../support/auth'
import { fixedClock, type FixedClock } from '../support/clock'
import { countRows, resetDb } from '../support/db'
import { fakeFetch, type FakeRouteSpec } from '../support/fake-fetch'
import { fakePipeline, type FakePipeline } from '../support/fake-pipeline'
import { sequentialIds } from '../support/ids'
import { getRequest, jsonRequest } from '../support/requests'
import { testEnv } from '../support/worker'
import {
  fixedDirectory,
  memoryPorts,
  MemoryRepository,
  recordingMailer,
  type RecordingMailer,
} from './fakes'
import {
  GRACE,
  leadsHarness,
  MAIL_FAKES,
  realisticPipeline,
  rustProfile,
  SCENARIO_CONTACTS,
  SCENARIO_FOUNDERS,
  scenarioRoutes,
  scenarioStartups,
  seedApplication,
  setupProfile,
  signIn,
  startupRoutes,
  storeBatch,
  ycPage,
  type LeadsHarness,
} from './support'

const db = env.DB
const MINUTE = 60_000
let user: SeededUser
let cookie: string

type Scenario = {
  dryRun?: boolean
  limit?: number | null
  dailyLimit?: number
  resume?: boolean
  seedBeta?: boolean
  pipeline?: (clock: FixedClock) => FakePipeline
  routes?: Record<string, FakeRouteSpec | FakeRouteSpec[]>
  perTick?: string
}

async function huntRun(h: LeadsHarness, headers: Record<string, string> = {}) {
  return h.worker.fetch(getRequest('/api/hunt', { cookie, headers }), undefined, h.env)
}

async function readRun(h: LeadsHarness): Promise<HuntRun> {
  return (await (await huntRun(h)).json()) as HuntRun
}

async function post(h: LeadsHarness, path: string, body: unknown) {
  return h.worker.fetch(jsonRequest(path, { body, cookie }), undefined, h.env)
}

async function scenario(options: Scenario = {}): Promise<LeadsHarness> {
  const clock = fixedClock(Date.now())
  const pipeline = options.pipeline?.(clock) ?? realisticPipeline(db, clock)
  const h = leadsHarness({
    clock,
    pipeline,
    routes: { ...scenarioRoutes(), ...options.routes },
    env: { HUNT_STARTUPS_PER_TICK: options.perTick ?? '1' },
  })
  await setupProfile(db, {
    dailyLimit: options.dailyLimit ?? 10,
    resume: options.resume ?? true,
    createdBy: user.id,
  })
  await storeBatch(db, 'winter-2024', scenarioStartups(), clock.now())
  if (options.seedBeta) await seedApplication(db, 'beta', 'APPLIED')
  const response = await post(h, '/api/hunt', {
    batch: 'W24',
    size: '1-10',
    limit: options.limit ?? null,
    dry_run: options.dryRun ?? false,
  })
  expect(response.status).toBe(202)
  return h
}

async function tickUntilDone(h: LeadsHarness, maxTicks = 12): Promise<HuntRun> {
  for (let tick = 0; tick < maxTicks; tick += 1) {
    h.clock.advance(MINUTE)
    await h.tick()
    const run = await readRun(h)
    if (!run.running) return run
  }
  throw new Error(`the hunt did not finish within ${maxTicks} ticks`)
}

async function inMemory(options: {
  criteria: HuntCriteria
  repository?: MemoryRepository
  mailer?: RecordingMailer
  withResume?: boolean
  dailyLimit?: number
}): Promise<{ report: HuntReport; events: HuntEvent[] }> {
  const events: HuntEvent[] = []
  const report = await runHuntInMemory({
    criteria: options.criteria,
    directory: fixedDirectory(scenarioStartups()),
    ports: memoryPorts(
      options.repository ?? new MemoryRepository(),
      SCENARIO_FOUNDERS,
      SCENARIO_CONTACTS,
    ),
    mailer: options.mailer ?? recordingMailer(),
    profile: rustProfile(options.withResume ?? true, options.dailyLimit ?? 10),
    day: '2026-10-25',
    pace: () => {},
    progress: { onDiscovered: () => {}, onEvent: (event) => events.push(event) },
  })
  return { report, events }
}

function criteria(dryRun: boolean, limit: number | null): HuntCriteria {
  return { batch: 'W24', team_size: { min: 1, max: 10 }, industry: null, limit, dry_run: dryRun }
}

async function applicationRows(): Promise<[string, string][]> {
  const rows = await db.prepare('SELECT yc_slug, status FROM applications ORDER BY id').all<{
    yc_slug: string
    status: string
  }>()
  return rows.results.map((row) => [row.yc_slug, row.status])
}

beforeEach(async () => {
  await resetDb(db)
  const signedIn = await signIn(db)
  user = signedIn.user
  cookie = signedIn.cookie
})

describe('hunt across cron ticks', () => {
  it('reproduces the Rust scenario run, one startup per tick', async () => {
    const expected = await inMemory({
      criteria: criteria(false, null),
      repository: MemoryRepository.seeded('beta'),
    })
    const h = await scenario({ seedBeta: true })

    const preparing = await readRun(h)
    expect(preparing).toMatchObject({ running: true, discovered: 4, events: [], report: null })

    h.clock.advance(MINUTE)
    await h.tick()
    expect((await readRun(h)).events.map((event) => [event.slug, event.outcome.kind])).toEqual([
      ['alpha', 'applied'],
      ['beta', 'already_processed'],
    ])

    const finished = await tickUntilDone(h)
    expect(finished).toEqual({
      running: false,
      criteria: criteria(false, null),
      discovered: 4,
      events: expected.events,
      report: expected.report,
      error: null,
    })
    expect(expected.report).toMatchObject({
      applied: 2,
      already_processed: 1,
      skipped_no_website: 1,
    })
    expect(
      h.pipeline.calls.create.map((call) => [call.input.ycSlug, call.input.kind, call.input.to]),
    ).toEqual([
      ['alpha', 'hunt', 'grace@alpha.com'],
      ['delta', 'hunt', 'hello@delta.com'],
    ])
    expect(await applicationRows()).toEqual([
      ['beta', 'APPLIED'],
      ['alpha', 'APPLIED'],
      ['gamma', 'SKIPPED'],
      ['delta', 'APPLIED'],
    ])
    const audit = await db
      .prepare("SELECT actor_type, summary FROM audit_log WHERE action = 'outreach.hunt_finished'")
      .first()
    expect(audit).toEqual({
      actor_type: 'system',
      summary:
        'Auto hunt on W24 finished: 2 applied, 0 previewed, 1 without website, 0 without contact, 0 failed',
    })
  })

  it('previews a dry run without sending or recording', async () => {
    const expected = await inMemory({ criteria: criteria(true, 2), withResume: false })
    const h = await scenario({ dryRun: true, limit: 2, resume: false, perTick: '2' })
    const finished = await tickUntilDone(h)
    expect(finished.events).toEqual(expected.events)
    expect(finished.report).toEqual(expected.report)
    expect(finished.report).toMatchObject({ previewed: 1, no_contact: 1 })
    expect(h.pipeline.calls.create).toEqual([])
    expect(await countRows(db, 'applications')).toBe(0)
  })

  it('records a missing contact but not a failed send', async () => {
    const expected = await inMemory({
      criteria: criteria(false, null),
      mailer: recordingMailer('hello@delta.com'),
    })
    const h = await scenario({
      pipeline: (clock) =>
        realisticPipeline(db, clock, {
          dispatch: [{ state: 'sent' }, { state: 'failed', detail: 'rejected' }],
        }),
    })
    const finished = await tickUntilDone(h)
    expect(finished.events).toEqual(expected.events)
    expect(finished.report).toEqual(expected.report)
    expect(await applicationRows()).toEqual([
      ['alpha', 'APPLIED'],
      ['beta', 'FAILED_NO_CONTACT'],
      ['gamma', 'SKIPPED'],
    ])
  })

  it('stops with daily_limit_reached once the budget recomputed from D1 is used up', async () => {
    const expected = await inMemory({ criteria: criteria(false, null), dailyLimit: 1 })
    const h = await scenario({ dailyLimit: 1 })
    const finished = await tickUntilDone(h)
    expect(finished.report).toEqual(expected.report)
    expect(finished.report).toMatchObject({ applied: 1, daily_limit_reached: true })
    expect(h.pipeline.calls.dispatch).toHaveLength(1)
  })

  it('honors limit and limit 0 like Rust', async () => {
    const limited = await scenario({ limit: 1 })
    const finished = await tickUntilDone(limited)
    expect(finished.events.map((event) => event.slug)).toEqual(['alpha'])
    expect(finished.report).toMatchObject({ applied: 1, daily_limit_reached: false })

    await resetDb(db)
    ;({ user, cookie } = await signIn(db))
    const none = await scenario({ limit: 0, seedBeta: true })
    const nothing = await tickUntilDone(none)
    expect(nothing.events).toEqual([])
    expect(nothing.report).toEqual({
      discovered: 4,
      already_processed: 0,
      skipped_no_website: 0,
      no_contact: 0,
      previewed: 0,
      applied: 0,
      send_failed: 0,
      daily_limit_reached: false,
    })
  })

  it('serializes unit outcomes without a detail key', async () => {
    const h = await scenario({ seedBeta: true })
    await tickUntilDone(h)
    const text = await (await huntRun(h)).text()
    expect(text).toContain('"outcome":{"kind":"applied"}')
    expect(text).toContain('"outcome":{"kind":"already_processed"}')
    expect(text).not.toContain('"detail"')
  })

  it('reaches the step through the real scheduled handler', async () => {
    const h = await scenario({ dryRun: true, resume: false, perTick: '4' })
    h.clock.advance(MINUTE)
    await h.worker.scheduled(h.clock.now(), h.env)
    const run = await readRun(h)
    expect(run.events.length).toBeGreaterThan(0)
  })
})

describe('hunt crash safety', () => {
  it('resolves a crash after the provider accepted on the next tick, without a second email', async () => {
    let crashed = false
    const h = await scenario({
      seedBeta: true,
      pipeline: (clock) => {
        const inner = realisticPipeline(db, clock)
        return {
          ...inner,
          dispatchClaimed: async (...args) => {
            const outcome = await inner.dispatchClaimed(...args)
            if (!crashed) {
              crashed = true
              throw new Error('isolate died after the provider accepted')
            }
            return outcome
          },
        }
      },
    })
    h.clock.advance(MINUTE)
    const first = await h.tick()
    expect(first?.errors).toEqual([
      { step: 'hunt', message: 'isolate died after the provider accepted' },
    ])
    expect((await readRun(h)).events).toEqual([])
    const candidate = await db
      .prepare("SELECT state, attempts FROM hunt_candidates WHERE slug = 'alpha'")
      .first()
    expect(candidate).toEqual({ state: 'sending', attempts: 1 })

    const finished = await tickUntilDone(h)
    expect(finished.events.map((event) => [event.slug, event.outcome.kind])).toEqual([
      ['alpha', 'applied'],
      ['beta', 'already_processed'],
      ['gamma', 'skipped_no_website'],
      ['delta', 'applied'],
    ])
    expect(finished.events[0].contact).toEqual({
      email: 'grace@alpha.com',
      founder: GRACE,
      origin: 'scraped',
    })
    const alphaDispatches = h.pipeline.calls.dispatch.filter(
      (call) => call.messageId === 'msg_000001',
    )
    expect(alphaDispatches).toHaveLength(1)
    expect(h.pipeline.calls.create).toHaveLength(2)
  })

  it('reverts a candidate whose message never got created and processes it again', async () => {
    const h = await scenario({ seedBeta: true })
    await db
      .prepare(
        `UPDATE hunt_candidates SET state = 'sending', message_id = 'msg_lost', attempts = 1,
           contact_json = '{}', email_json = '{}' WHERE slug = 'alpha'`,
      )
      .run()
    const finished = await tickUntilDone(h)
    expect(finished.events[0]).toMatchObject({ slug: 'alpha', outcome: { kind: 'applied' } })
  })

  it('waits on an unknown outcome and commits once the message is sent', async () => {
    const pipeline = fakePipeline({
      dispatch: [
        {
          state: 'queued',
          messageId: '',
          reason: 'unknown_outcome',
          nextAttemptAt: Date.now() + MINUTE,
          detail: 'Resend did not answer within 15 s',
        },
      ],
    })
    const h = await scenario({ seedBeta: true, pipeline: () => pipeline })
    h.clock.advance(MINUTE)
    await h.tick()
    h.clock.advance(MINUTE)
    await h.tick()
    expect((await readRun(h)).events).toEqual([])
    expect(pipeline.calls.dispatch).toHaveLength(1)

    pipeline.setState(pipeline.calls.dispatch[0].messageId, { status: 'sent', providerId: 're_1' })
    const finished = await tickUntilDone(h)
    expect(finished.events[0]).toMatchObject({ slug: 'alpha', outcome: { kind: 'applied' } })
    expect(pipeline.calls.dispatch).toHaveLength(2)
  })

  it('gives up on a startup that crashes processing 3 times (poison rule)', async () => {
    const pipeline = fakePipeline()
    const crashing: FakePipeline = {
      ...pipeline,
      suppressedAmong: async (addresses) => {
        if (addresses.includes('grace@alpha.com')) throw new Error('worker exceeded CPU')
        return pipeline.suppressedAmong(addresses)
      },
    }
    const h = await scenario({ dryRun: true, resume: false, pipeline: () => crashing })
    for (let tick = 0; tick < 3; tick += 1) {
      h.clock.advance(MINUTE)
      await h.tick()
    }
    const attempts = await db
      .prepare("SELECT attempts FROM hunt_candidates WHERE slug = 'alpha'")
      .first<{ attempts: number }>()
    expect(attempts?.attempts).toBe(3)
    expect((await readRun(h)).running).toBe(true)

    const finished = await tickUntilDone(h)
    expect(finished.events[0]).toEqual({
      slug: 'alpha',
      company_name: 'alpha Inc',
      outcome: {
        kind: 'send_failed',
        detail: 'scraping error: alpha could not be processed within platform limits',
      },
      contact: null,
      email: null,
    })
    expect(finished.report).toMatchObject({ send_failed: 1, no_contact: 1, previewed: 1 })
  })

  it('fails the run after 5 consecutive step errors', async () => {
    let broken = false
    const pipeline = fakePipeline({
      dispatch: [
        {
          state: 'queued',
          messageId: '',
          reason: 'unknown_outcome',
          nextAttemptAt: Date.now() + MINUTE,
          detail: 'Resend did not answer within 15 s',
        },
      ],
    })
    const flaky: FakePipeline = {
      ...pipeline,
      messageState: async (messageId) => {
        if (broken) throw new Error('D1_ERROR: database is locked')
        return pipeline.messageState(messageId)
      },
    }
    const h = await scenario({ seedBeta: true, pipeline: () => flaky })
    h.clock.advance(MINUTE)
    await h.tick()
    broken = true
    for (let tick = 0; tick < 4; tick += 1) {
      h.clock.advance(MINUTE)
      await h.tick()
      expect((await readRun(h)).running).toBe(true)
    }
    h.clock.advance(MINUTE)
    await h.tick()
    expect(await readRun(h)).toMatchObject({
      running: false,
      report: null,
      error: 'repository error: D1_ERROR: database is locked',
    })
  })

  it('treats a startup recorded by hand while it was scraped as already processed', async () => {
    const h = await scenario({
      routes: {
        'https://www.ycombinator.com/companies/alpha': async () => {
          await seedApplication(db, 'alpha', 'SKIPPED')
          return { body: ycPage([GRACE]) }
        },
      },
    })
    h.clock.advance(MINUTE)
    await h.tick()
    expect((await readRun(h)).events[0]).toEqual({
      slug: 'alpha',
      company_name: 'alpha Inc',
      outcome: { kind: 'already_processed' },
      contact: null,
      email: null,
    })
    expect(h.pipeline.calls.create).toEqual([])
  })

  it('treats a repeated slug as already processed once a live run recorded it', async () => {
    const clock = fixedClock(Date.now())
    const [alpha] = scenarioStartups()
    const h = leadsHarness({
      clock,
      pipeline: realisticPipeline(db, clock),
      routes: scenarioRoutes(),
      env: { HUNT_STARTUPS_PER_TICK: '2' },
    })
    await setupProfile(db, { createdBy: user.id })
    await storeBatch(db, 'winter-2024', [alpha, { ...alpha, name: 'alpha again' }], clock.now())
    expect((await post(h, '/api/hunt', { batch: 'W24', dry_run: false })).status).toBe(202)
    const finished = await tickUntilDone(h)
    expect(finished.events.map((event) => [event.company_name, event.outcome.kind])).toEqual([
      ['alpha Inc', 'applied'],
      ['alpha again', 'already_processed'],
    ])
    expect(h.pipeline.calls.dispatch).toHaveLength(1)
  })

  it('waits while mail is paused', async () => {
    const h = await scenario()
    await db
      .prepare('UPDATE scheduler_state SET mail_paused_until = ?1 WHERE id = 1')
      .bind(h.clock.now() + 60 * MINUTE)
      .run()
    h.clock.advance(MINUTE)
    await h.tick()
    const run = await readRun(h)
    expect(run.running).toBe(true)
    expect(run.events).toEqual([])
    expect(h.fetch.calls).toEqual([])
  })
})

describe('hunt control and polling', () => {
  it('cancels while a tick holds the lease; the in-flight message still records APPLIED', async () => {
    // The pipeline only runs during the tick, after `h` is assigned.
    const h: LeadsHarness = await scenario({
      pipeline: (clock) => {
        const inner = realisticPipeline(db, clock)
        return {
          ...inner,
          dispatchClaimed: async (...args) => {
            const canceled = await post(h, '/api/hunt/cancel', {})
            expect(canceled.status).toBe(200)
            return inner.dispatchClaimed(...args)
          },
        }
      },
    })
    h.clock.advance(MINUTE)
    await h.tick()
    const run = await readRun(h)
    expect(run).toEqual({
      running: false,
      criteria: criteria(false, null),
      discovered: 4,
      events: [],
      report: null,
      error: 'hunt canceled',
    })
    expect(await applicationRows()).toEqual([['alpha', 'APPLIED']])
    const again = await post(h, '/api/hunt/cancel', {})
    expect(again.status).toBe(409)
    expect(await again.json()).toEqual({
      error: 'no hunt is running',
      code: 'invalid_state',
      details: { status: 'canceled' },
    })
    const audit = await db
      .prepare("SELECT summary FROM audit_log WHERE action = 'outreach.hunt_canceled'")
      .first()
    expect(audit).toEqual({ summary: 'Riandra Diva stopped the auto hunt on W24' })
  })

  it('returns the legacy HuntRun from POST /api/hunt/cancel', async () => {
    const h = await scenario({ seedBeta: true })
    h.clock.advance(MINUTE)
    await h.tick()
    const response = await post(h, '/api/hunt/cancel', {})
    const body = (await response.json()) as HuntRun
    expect(body).toMatchObject({ running: false, report: null, error: 'hunt canceled' })
    expect(body.events).toHaveLength(2)
  })

  it('allows a single run under concurrent POSTs', async () => {
    const clock = fixedClock(Date.now())
    const h = leadsHarness({ clock, routes: scenarioRoutes() })
    await storeBatch(db, 'winter-2024', scenarioStartups(), clock.now())
    const body = { batch: 'W24', dry_run: true }
    const responses = await Promise.all([
      post(h, '/api/hunt', body),
      post(h, '/api/hunt', body),
      post(h, '/api/hunt', body),
    ])
    const statuses = responses.map((response) => response.status).sort()
    expect(statuses).toEqual([202, 409, 409])
    const conflict = responses.find((response) => response.status === 409) as Response
    expect(await conflict.json()).toEqual({ error: 'a hunt is already running' })
    expect(await countRows(db, 'hunt_runs')).toBe(1)
  })

  it('answers 304 to an unchanged poll and a new ETag after progress', async () => {
    const h = await scenario({ seedBeta: true })
    const first = await huntRun(h)
    const etag = first.headers.get('ETag') as string
    expect(etag).toBe('"hnt_000001.running.4.0"')
    expect(first.headers.get('Cache-Control')).toBe('private, no-cache')

    const unchanged = await huntRun(h, { 'If-None-Match': etag })
    expect(unchanged.status).toBe(304)
    expect(await unchanged.text()).toBe('')
    expect(unchanged.headers.get('ETag')).toBe(etag)

    h.clock.advance(MINUTE)
    await h.tick()
    const changed = await huntRun(h, { 'If-None-Match': etag })
    expect(changed.status).toBe(200)
    expect(changed.headers.get('ETag')).toBe('"hnt_000001.running.4.2"')
  })

  it('keeps the ETag through a tick that changes nothing the run shows', async () => {
    const h = await scenario()
    const etag = (await huntRun(h)).headers.get('ETag') as string
    await db
      .prepare('UPDATE scheduler_state SET mail_paused_until = ?1 WHERE id = 1')
      .bind(h.clock.now() + 60 * MINUTE)
      .run()
    h.clock.advance(MINUTE)
    const summary = await h.tick()
    expect(summary?.steps.hunt.claimed).toBe(1)
    expect((await huntRun(h, { 'If-None-Match': etag })).status).toBe(304)
  })

  it('never answers 304 for a run that ended after the poller last looked', async () => {
    // A poll during the background prepare sees the lease claim; the prepare then fails within
    // the same millisecond, and that run never changes again.
    let duringPrepare: string | null = null
    const h: LeadsHarness = leadsHarness({
      clock: fixedClock(Date.now()),
      routes: {
        'https://yc-oss.github.io/api/batches/winter-2099.json': async () => {
          duringPrepare = (await huntRun(h)).headers.get('ETag')
          return { status: 404 }
        },
      },
    })
    expect((await post(h, '/api/hunt', { batch: 'W99', dry_run: true })).status).toBe(202)
    expect(duringPrepare).toBe('"hnt_000001.preparing.none.0"')
    const after = await huntRun(h, { 'If-None-Match': duringPrepare ?? '' })
    expect(after.status).toBe(200)
    expect(await after.json()).toMatchObject({
      running: false,
      error: 'startup directory error: batch `W99` not found',
    })
  })

  it('shows a cancel to a poller that looked earlier in the same millisecond', async () => {
    let duringTick: string | null = null
    const h: LeadsHarness = await scenario({
      pipeline: (clock) => {
        const inner = realisticPipeline(db, clock)
        return {
          ...inner,
          dispatchClaimed: async (...args) => {
            duringTick = (await huntRun(h)).headers.get('ETag')
            expect((await post(h, '/api/hunt/cancel', {})).status).toBe(200)
            return inner.dispatchClaimed(...args)
          },
        }
      },
    })
    h.clock.advance(MINUTE)
    await h.tick()
    expect(duringTick).toBe('"hnt_000001.running.4.0"')
    const after = await huntRun(h, { 'If-None-Match': duringTick ?? '' })
    expect(after.status).toBe(200)
    expect(after.headers.get('ETag')).toBe('"hnt_000001.canceled.4.0"')
    expect(((await after.json()) as HuntRun).running).toBe(false)
  })

  it('needs a running hunt to cancel', async () => {
    const h = leadsHarness()
    const response = await post(h, '/api/hunt/cancel', {})
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'no hunt is running',
      code: 'invalid_state',
      details: { status: 'none' },
    })
  })
})

describe('hunt preparation', () => {
  async function insertRun(criteriaJson: HuntCriteria, prepareAttempts = 0): Promise<void> {
    await db
      .prepare(
        `INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, limit_count,
           prepare_attempts, created_by, created_at, updated_at)
         VALUES ('hnt_manual', 'preparing', 1, ?1, ?2, ?3, ?4, ?5, 1, 1)`,
      )
      .bind(
        JSON.stringify(criteriaJson),
        criteriaJson.dry_run ? 1 : 0,
        criteriaJson.limit,
        prepareAttempts,
        user.id,
      )
      .run()
  }

  async function prepareError(
    criteriaJson: HuntCriteria,
    setup: () => Promise<void> = async () => {},
    routes: Record<string, FakeRouteSpec> = {},
    prepareAttempts = 0,
  ): Promise<string | null> {
    await resetDb(db)
    ;({ user, cookie } = await signIn(db))
    await setup()
    await insertRun(criteriaJson, prepareAttempts)
    const h = leadsHarness({ clock: fixedClock(Date.now()), routes })
    await h.tick()
    const run = await readRun(h)
    expect(run.running).toBe(false)
    expect(run.report).toBeNull()
    return run.error
  }

  it('fails with the Rust texts when validation or the directory fails', async () => {
    const live = criteria(false, null)
    expect(await prepareError({ ...live, batch: ' ' })).toBe(
      'invalid input: batch must not be empty',
    )
    expect(await prepareError(live, () => setupProfile(db, { resume: false }).then(() => {}))).toBe(
      'invalid input: a resume attachment is required unless running with dry run',
    )
    expect(await prepareError(live, () => setupProfile(db, { dailyLimit: 0 }).then(() => {}))).toBe(
      'invalid input: daily limit is zero, nothing can be sent',
    )
    expect(await prepareError({ ...criteria(true, null), batch: 'Q24' })).toBe(
      'invalid input: unrecognized batch `Q24`; use codes like W24, S24, F24, X25 or names like winter-2024',
    )
    expect(
      await prepareError({ ...criteria(true, null), batch: 'W99' }, async () => {}, {
        'https://yc-oss.github.io/api/batches/winter-2099.json': { status: 404 },
      }),
    ).toBe('startup directory error: batch `W99` not found')
    expect(await prepareError(criteria(true, null), async () => {}, {}, 3)).toBe(
      'startup directory error: the batch could not be prepared within platform limits',
    )
  })

  it('prepares in a tick when the background prepare did not run, then advances', async () => {
    const clock = fixedClock(Date.now())
    const h = leadsHarness({
      clock,
      routes: scenarioRoutes(),
      env: { HUNT_STARTUPS_PER_TICK: '4' },
    })
    await storeBatch(db, 'winter-2024', scenarioStartups(), clock.now())
    await insertRun(criteria(true, null))
    await h.tick([huntTickStep])
    expect(await readRun(h)).toMatchObject({ running: true, discovered: 4, events: [] })
    const prepared = await db
      .prepare('SELECT status, prepare_attempts, cursor FROM hunt_runs')
      .first()
    expect(prepared).toEqual({ status: 'running', prepare_attempts: 1, cursor: 0 })
    clock.advance(MINUTE)
    await h.tick()
    expect((await readRun(h)).events.length).toBeGreaterThan(0)
  })

  it('finishes an empty batch with an all-zero report', async () => {
    const clock = fixedClock(Date.now())
    const h = leadsHarness({ clock })
    await storeBatch(db, 'winter-2024', [], clock.now())
    await insertRun(criteria(true, null))
    await h.tick()
    const run = await tickUntilDone(h)
    expect(run.report).toMatchObject({ discovered: 0, previewed: 0 })
  })

  it('needs fetches for the batch file and two redirect hops before it prepares', async () => {
    const clock = fixedClock(Date.now())
    await insertRun(criteria(true, null))
    const deps = createDeps(testEnv(), {
      ...MAIL_FAKES,
      clock,
      ids: sequentialIds(),
      fetch: fakeFetch({
        'https://yc-oss.github.io/api/batches/winter-2024.json': { status: 404 },
      }),
    })
    const tick = (fetches: number): TickContext => ({
      deps,
      ctx: createExecutionContext(),
      now: clock.now(),
      tickId: 'tick_test',
      budget: createBudget({ ...TICK_LIMITS, sends: 5, fetches }, clock),
      summary: { steps: {}, errors: [] },
      isCleanupTick: false,
    })
    const runRow = () =>
      db.prepare('SELECT status, prepare_attempts, lease_token FROM hunt_runs').first()

    await huntTickStep.run(tick(2))
    expect(await runRow()).toEqual({ status: 'preparing', prepare_attempts: 0, lease_token: null })
    await huntTickStep.run(tick(3))
    expect(await runRow()).toEqual({ status: 'failed', prepare_attempts: 1, lease_token: null })
  })

  it('lets a startup that started before the tick deadline finish its scrape', async () => {
    // The base page answers after the 40 s deadline; the sub-pages were paid for up front.
    const clock = fixedClock(Date.now())
    const [alpha] = scenarioStartups()
    const routes = startupRoutes(alpha, { html: '<p>Welcome</p>' })
    routes['https://alpha.com/'] = () => {
      clock.advance(41_000)
      return { body: '<p>Welcome</p>' }
    }
    routes['https://alpha.com/about'] = { body: '<p>Write to hello@alpha.com</p>' }
    const h = leadsHarness({ clock, routes, env: { HUNT_STARTUPS_PER_TICK: '4' } })
    await storeBatch(db, 'winter-2024', [alpha, scenarioStartups()[1]], clock.now())
    expect((await post(h, '/api/hunt', { batch: 'W24', dry_run: true })).status).toBe(202)

    await h.tick()
    const run = await readRun(h)
    expect(
      run.events.map((event) => [event.slug, event.outcome.kind, event.contact?.email]),
    ).toEqual([['alpha', 'previewed', 'hello@alpha.com']])
    expect(run.running).toBe(true)
  })

  it('reports a rendered subject past the message limit as a failed send, with no message', async () => {
    const clock = fixedClock(Date.now())
    const h = leadsHarness({
      clock,
      pipeline: realisticPipeline(db, clock),
      routes: scenarioRoutes(),
      env: { HUNT_STARTUPS_PER_TICK: '4' },
    })
    // 49 clauses fit the stored template (980 characters) but render to 1,176 characters.
    await setupProfile(db, {
      createdBy: user.id,
      template: { subject: '{{one_liner_clause}}'.repeat(49), body: 'Hi {{founder_first_name}}' },
    })
    await storeBatch(db, 'winter-2024', [scenarioStartups()[0]], clock.now())
    expect((await post(h, '/api/hunt', { batch: 'W24', dry_run: false })).status).toBe(202)

    const finished = await tickUntilDone(h)
    expect(finished.events).toHaveLength(1)
    expect(finished.events[0]).toMatchObject({
      slug: 'alpha',
      outcome: {
        kind: 'send_failed',
        detail: 'invalid input: subject must be at most 998 characters',
      },
      contact: { email: 'grace@alpha.com', founder: GRACE, origin: 'scraped' },
      email: { to: 'grace@alpha.com', body: 'Hi Grace' },
    })
    expect(finished.report).toMatchObject({ send_failed: 1, applied: 0 })
    expect(h.pipeline.calls.create).toEqual([])
    expect(await countRows(db, 'applications')).toBe(0)
  })

  it('keeps per-tick fetches within the budget when two live startups run', async () => {
    const h = await scenario({ perTick: '2' })
    h.clock.advance(MINUTE)
    const before = h.fetch.calls.length
    const summary = await h.tick()
    expect(h.fetch.calls.length - before).toBeLessThanOrEqual(32)
    expect(summary?.steps.hunt.fetches).toBeLessThanOrEqual(32)
    expect(summary?.steps.tick.fetches_left).toBeGreaterThanOrEqual(0)
  })
})
