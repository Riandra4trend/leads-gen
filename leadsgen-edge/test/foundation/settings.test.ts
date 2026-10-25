import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TSystemSummary } from '../../src/contracts/api'
import type { Env } from '../../src/env'
import { CAPABILITIES } from '../../src/settings/capabilities'
import { insertSession, seedUser, type SeededUser } from '../support/auth'
import { fixedClock, TEST_NOW } from '../support/clock'
import { resetDb } from '../support/db'
import { fakeLeadsInfo } from '../support/fake-leads-info'
import { DEFAULT_IDENTITIES, fakeMailInfo } from '../support/fake-mail-info'
import { getRequest } from '../support/requests'
import { makeWorker, testEnv } from '../support/worker'

const LEGACY_KEYS = [
  'mailer_provider',
  'mailer_configured',
  'sender',
  'resume_loaded',
  'hunt_running',
]
const EXTRA_KEYS = ['capabilities', 'user', 'quota', 'sender_domains', 'identities', 'system']

let user: SeededUser
let cookie: string

async function getSettings(
  overrides: Parameters<typeof makeWorker>[0] = {},
  workerEnv: Env = env,
): Promise<Record<string, unknown>> {
  const worker = makeWorker({ clock: fixedClock(TEST_NOW), ...overrides })
  const response = await worker.fetch(getRequest('/api/settings', { cookie }), undefined, workerEnv)
  expect(response.status).toBe(200)
  return (await response.json()) as Record<string, unknown>
}

describe('GET /api/settings', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    user = await seedUser(env.DB, {
      email: 'riandradiva@weaveward.com',
      name: 'Riandra Diva',
      now: TEST_NOW,
    })
    cookie = (await insertSession(env.DB, user.id, { now: TEST_NOW })).cookie
  })

  it('returns the five legacy keys plus the edge extras, composed from the infos', async () => {
    const body = await getSettings({ leads: () => fakeLeadsInfo(), mail: () => fakeMailInfo() })
    expect(Object.keys(body).sort()).toEqual([...LEGACY_KEYS, ...EXTRA_KEYS].sort())
    expect(body).toEqual({
      mailer_provider: 'Log',
      mailer_configured: true,
      sender: 'Riandra Diva <riandradiva@weaveward.com>',
      resume_loaded: true,
      hunt_running: false,
      capabilities: [...CAPABILITIES],
      user: { id: user.id, email: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
      quota: {
        day: '2026-10-25',
        sent_today: 12,
        daily_cap: 50,
        remaining: 38,
        outreach_sent_today: 5,
        outreach_daily_limit: 20,
        resets_at: '2026-10-26T00:00:00.000Z',
        paused_until: null,
        pause_reason: null,
      },
      sender_domains: ['weaveward.com'],
      identities: DEFAULT_IDENTITIES,
      system: {
        scheduler_healthy: false,
        last_tick_at: null,
        provider_health: 'ok',
        provider_detail: null,
        last_tick_summary: null,
      },
    })
  })

  it('lists every capability of 6.2.2', () => {
    expect(CAPABILITIES).toEqual([
      'auth',
      'mail',
      'inbox',
      'campaigns',
      'templates',
      'suppressions',
      'activity',
      'profile',
      'hunt_control',
    ])
  })

  it('reports the defaults of an empty database through the real infos', async () => {
    const body = await getSettings()
    expect(body).toMatchObject({
      mailer_provider: 'Log',
      mailer_configured: false,
      sender: '',
      resume_loaded: false,
      hunt_running: false,
      identities: [],
      quota: {
        sent_today: 0,
        daily_cap: 50,
        remaining: 50,
        outreach_daily_limit: 20,
        resets_at: '2026-10-26T00:00:00.000Z',
      },
    })
  })

  it('needs both a configured mailer and an outreach sender for mailer_configured (D10)', async () => {
    const resendWithoutKey = testEnv({ MAILER: 'resend', RESEND_API_KEY: undefined })
    const noKey = await getSettings({ leads: () => fakeLeadsInfo() }, resendWithoutKey)
    expect(noKey.mailer_provider).toBe('Resend')
    expect(noKey.mailer_configured).toBe(false)

    const resendWithKey = testEnv({ MAILER: 'resend', RESEND_API_KEY: 're_test_placeholder' })
    expect(
      (await getSettings({ leads: () => fakeLeadsInfo() }, resendWithKey)).mailer_configured,
    ).toBe(true)
    const noSender = await getSettings({ leads: () => fakeLeadsInfo({ senderSet: false }) })
    expect(noSender.mailer_configured).toBe(false)
  })

  it('reflects hunt state, the pause and provider health', async () => {
    await env.DB.prepare(
      "UPDATE scheduler_state SET last_tick_finished_at = ?1, provider_health = 'quota_exhausted', provider_detail = 'daily quota' WHERE id = 1",
    )
      .bind(TEST_NOW - 60_000)
      .run()
    const body = await getSettings({
      leads: () => fakeLeadsInfo({ huntRunning: true }),
      mail: () =>
        fakeMailInfo({
          quota: { pausedUntil: Date.UTC(2026, 9, 26), pauseReason: 'quota_exhausted' },
        }),
    })
    expect(body.hunt_running).toBe(true)
    expect(body.quota).toMatchObject({
      paused_until: '2026-10-26T00:00:00.000Z',
      pause_reason: 'quota_exhausted',
    })
    expect(body.system).toEqual({
      scheduler_healthy: true,
      last_tick_at: new Date(TEST_NOW - 60_000).toISOString(),
      provider_health: 'quota_exhausted',
      provider_detail: 'daily quota',
      last_tick_summary: null,
    })
  })

  it('includes the counters of the last tick (7.15)', async () => {
    await makeWorker({ clock: fixedClock(TEST_NOW) }).scheduled(TEST_NOW)
    const system = (await getSettings()).system as TSystemSummary
    expect(system.scheduler_healthy).toBe(true)
    expect(system.last_tick_summary?.errors).toEqual([])
    expect(system.last_tick_summary?.steps.tick).toMatchObject({ duration_ms: 0 })
    expect(system.last_tick_summary?.steps.dispatch).toEqual({
      claimed: 0,
      sent: 0,
      queued: 0,
      failed: 0,
      cap_reached: 0,
    })
  })

  it('passes only the documented summary shape to the SPA', async () => {
    const store = (json: string) =>
      env.DB.prepare('UPDATE scheduler_state SET last_tick_summary_json = ?1 WHERE id = 1')
        .bind(json)
        .run()
    await store('{"steps":[],"errors":[]}')
    expect((await getSettings()).system).toMatchObject({ last_tick_summary: null })
    await store('{"steps":{"hunt":{"committed":1}},"errors":[{"step":"hunt"}]}')
    expect((await getSettings()).system).toMatchObject({ last_tick_summary: null })
    await store(
      '{"steps":{"dispatch":{"sent":2,"note":"x"}},"errors":[{"step":"hunt","message":"boom"}]}',
    )
    const system = (await getSettings()).system as TSystemSummary
    expect(system.last_tick_summary).toEqual({
      steps: { dispatch: { sent: 2 } },
      errors: [{ step: 'hunt', message: 'boom' }],
    })
  })

  it('marks the scheduler unhealthy when the last tick is older than 3 minutes', async () => {
    await env.DB.prepare('UPDATE scheduler_state SET last_tick_finished_at = ?1 WHERE id = 1')
      .bind(TEST_NOW - 3 * 60_000 - 1)
      .run()
    expect((await getSettings()).system).toMatchObject({ scheduler_healthy: false })
  })
})

describe('GET /api/health and /robots.txt', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    user = await seedUser(env.DB, { email: 'riandradiva@weaveward.com', now: TEST_NOW })
    cookie = (await insertSession(env.DB, user.id, { now: TEST_NOW })).cookie
  })

  it('answers the constant health body with a session', async () => {
    const response = await makeWorker().fetch(getRequest('/api/health', { cookie }))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
  })

  it('serves robots.txt to everyone', async () => {
    const response = await makeWorker().fetch('/robots.txt')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toMatch(/^text\/plain/)
    expect(await response.text()).toBe('User-agent: *\nDisallow: /\n')
  })
})
