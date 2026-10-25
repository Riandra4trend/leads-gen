import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { createDeps } from '../../src/deps'
import { BATCH_MAX_BYTES, META_URL } from '../../src/leads/directory-client'
import {
  DIRECTORY_STALE_MAX_MS,
  ensureBatch,
  ensureMeta,
  huntCandidates,
} from '../../src/leads/directory-store'
import { createBudget, REQUEST_LIMITS } from '../../src/lib/budget'
import type { Logger } from '../../src/lib/log'
import { fixedClock } from '../support/clock'
import { countRows, resetDb } from '../support/db'
import { fakeFetch, type FakeRouteSpec } from '../support/fake-fetch'
import { testEnv } from '../support/worker'
import batchJson from '../fixtures/leads/batch.json?raw'
import { MAIL_FAKES } from './support'

const db = env.DB
const HOUR = 3_600_000
const START = Date.UTC(2026, 9, 25, 9, 0, 0)
const BATCH_URL = 'https://yc-oss.github.io/api/batches/winter-2024.json'

function recordingLog(): Logger & { events: string[] } {
  const events: string[] = []
  const log: Logger & { events: string[] } = {
    events,
    debug: () => {},
    info: () => {},
    warn: (event) => events.push(event),
    error: (event) => events.push(event),
    child: () => log,
  }
  return log
}

function directory(routes: Record<string, FakeRouteSpec | FakeRouteSpec[]>) {
  const clock = fixedClock(START)
  const fetcher = fakeFetch(routes)
  const log = recordingLog()
  const deps = createDeps(testEnv(), { ...MAIL_FAKES, clock, fetch: fetcher, log })
  const budget = () => createBudget(REQUEST_LIMITS, clock)
  return { clock, fetcher, log, deps, budget }
}

async function companySlugs(): Promise<string[]> {
  return (await huntCandidates(db, 'winter-2024', { min: 1, max: 100 }, [])).map(
    (startup) => startup.slug,
  )
}

const META = JSON.stringify({
  batches: {
    'winter-2024': { name: 'Winter 2024', count: 248 },
    'summer-2024': { name: 'Summer 2024', count: 240 },
  },
})

describe('D1 directory cache', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('syncs a batch once per TTL and replaces it atomically on refresh', async () => {
    const smaller = JSON.stringify([{ slug: 'solo', name: 'Solo', team_size: 2 }])
    const { clock, fetcher, deps, budget } = directory({
      [BATCH_URL]: [{ body: batchJson }, { body: smaller }],
    })

    await ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())
    expect(await companySlugs()).toEqual(['ledgerly', 'shipfast', 'bigco'])
    clock.advance(HOUR - 1)
    await ensureBatch(deps, budget(), 'winter-2024', 'winter-2024', clock.now())
    expect(fetcher.count(BATCH_URL)).toBe(1)

    clock.advance(2)
    await ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())
    expect(fetcher.count(BATCH_URL)).toBe(2)
    expect(await companySlugs()).toEqual(['solo'])
    const sync = await db
      .prepare("SELECT synced_at, item_count FROM directory_syncs WHERE key = 'batch:winter-2024'")
      .first()
    expect(sync).toEqual({ synced_at: START + HOUR + 1, item_count: 1 })
  })

  it('serves the stale copy when the upstream fails, for up to 7 days', async () => {
    const { clock, deps, log, budget } = directory({
      [BATCH_URL]: [{ body: batchJson }, { status: 503 }, { error: 'down' }],
    })
    await ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())
    clock.advance(2 * HOUR)
    await ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())
    expect(await companySlugs()).toEqual(['ledgerly', 'shipfast', 'bigco'])
    expect(log.events).toContain('directory.stale_served')

    clock.set(START + DIRECTORY_STALE_MAX_MS + 1)
    await expect(ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())).rejects.toThrow(
      `startup directory error: cannot reach ${BATCH_URL}: down`,
    )
  })

  it('answers the Rust 502 texts when there is no copy', async () => {
    const cases: [FakeRouteSpec, string | RegExp][] = [
      [{ status: 404 }, 'startup directory error: batch `W24` not found'],
      [{ error: 'dns failure' }, `startup directory error: cannot reach ${BATCH_URL}: dns failure`],
      [
        { status: 503 },
        `startup directory error: HTTP status server error (503 Service Unavailable) for url (${BATCH_URL})`,
      ],
      [
        { status: 403 },
        `startup directory error: HTTP status client error (403 Forbidden) for url (${BATCH_URL})`,
      ],
      [{ body: '{"oops":' }, /^startup directory error: unexpected YC directory payload: /],
      [
        { body: '{"not":"an array"}' },
        /^startup directory error: unexpected YC directory payload: /,
      ],
      [
        { body: 'x'.repeat(BATCH_MAX_BYTES + 10) },
        `startup directory error: unexpected YC directory payload: response exceeds ${BATCH_MAX_BYTES} bytes`,
      ],
    ]
    for (const [spec, text] of cases) {
      await resetDb(db)
      const { deps, budget, clock } = directory({ [BATCH_URL]: spec })
      const attempt = ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())
      await expect(attempt).rejects.toMatchObject({ status: 502 })
      await expect(ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())).rejects.toThrow(
        text,
      )
    }
  })

  it('follows at most two redirect hops to the batch file', async () => {
    const { deps, budget, clock, fetcher } = directory({
      [BATCH_URL]: { redirect: 'https://yc-oss.github.io/api/batches/w24.json', status: 301 },
      'https://yc-oss.github.io/api/batches/w24.json': {
        redirect: 'https://yc-oss.github.io/b.json',
      },
      'https://yc-oss.github.io/b.json': { body: batchJson },
    })
    await ensureBatch(deps, budget(), 'winter-2024', 'W24', clock.now())
    expect(fetcher.calls).toHaveLength(3)
    expect(await countRows(db, 'yc_companies')).toBe(3)
  })

  it('caches meta.json and serves batches newest first', async () => {
    const { deps, budget, clock, fetcher } = directory({ [META_URL]: { body: META } })
    const first = await ensureMeta(deps, budget(), clock.now())
    const second = await ensureMeta(deps, budget(), clock.now())
    expect(first).toEqual([
      { slug: 'summer-2024', name: 'Summer 2024', count: 240 },
      { slug: 'winter-2024', name: 'Winter 2024', count: 248 },
    ])
    expect(second).toEqual(first)
    expect(fetcher.count(META_URL)).toBe(1)
  })

  it('answers the Rust meta errors, or the stale list', async () => {
    const missing = directory({ [META_URL]: { status: 404 } })
    await expect(ensureMeta(missing.deps, missing.budget(), START)).rejects.toThrow(
      `startup directory error: ${META_URL} not found`,
    )
    const garbled = directory({ [META_URL]: { body: '[1' } })
    await expect(ensureMeta(garbled.deps, garbled.budget(), START)).rejects.toThrow(
      /^startup directory error: unexpected YC meta payload: /,
    )

    const flaky = directory({ [META_URL]: [{ body: META }, { error: 'reset' }] })
    await ensureMeta(flaky.deps, flaky.budget(), START)
    const stale = await ensureMeta(flaky.deps, flaky.budget(), START + 3 * HOUR)
    expect(stale.map((batch) => batch.slug)).toEqual(['summer-2024', 'winter-2024'])
    expect(flaky.log.events).toContain('directory.stale_served')
  })

  it('charges each hop to the request budget', async () => {
    const { deps, clock } = directory({ [META_URL]: { body: META } })
    const budget = createBudget(REQUEST_LIMITS, clock)
    await ensureMeta(deps, budget, clock.now())
    expect(budget.left('fetches')).toBe(REQUEST_LIMITS.fetches - 1)
  })
})
