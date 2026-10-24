import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { makeWorker } from '../support/worker'
import { insertSession, loginCookie, seedUser, TEST_PASSWORD } from '../support/auth'
import { countingDb } from '../support/counting-db'
import { countRows, resetDb } from '../support/db'
import { fakeFetch } from '../support/fake-fetch'
import { sequentialIds } from '../support/ids'
import { seededRandom } from '../support/random'
import { getRequest } from '../support/requests'

describe('test support helpers', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
  })

  it('resetDb empties every table and restores the singleton rows', async () => {
    const user = await seedUser(env.DB, { email: 'riandra@weaveward.com' })
    await insertSession(env.DB, user.id)
    await env.DB.prepare('UPDATE app_config SET daily_send_cap = 0 WHERE id = 1').run()
    await resetDb(env.DB)
    expect(await countRows(env.DB, 'users')).toBe(0)
    expect(await countRows(env.DB, 'sessions')).toBe(0)
    for (const table of ['app_config', 'outreach_profile', 'scheduler_state']) {
      expect(await countRows(env.DB, table)).toBe(1)
    }
    const config = await env.DB.prepare('SELECT daily_send_cap FROM app_config').first()
    expect(config).toEqual({ daily_send_cap: null })
  })

  it('sessionCookie and loginCookie both produce a working session', async () => {
    const user = await seedUser(env.DB, { email: 'riandra@weaveward.com' })
    const worker = makeWorker()
    const viaInsert = (await insertSession(env.DB, user.id)).cookie
    const viaLogin = await loginCookie(worker.handler, env, user.email, TEST_PASSWORD)
    for (const cookie of [viaInsert, viaLogin]) {
      expect((await worker.fetch(getRequest('/api/health', { cookie }))).status).toBe(200)
    }
  })

  it('countingDb counts statements and batches as one query each', async () => {
    const counting = countingDb(env.DB)
    await counting.db.prepare('SELECT 1').first()
    await counting.db.prepare('SELECT ?1 AS v').bind(2).all()
    await counting.db.batch([
      counting.db.prepare('SELECT 1'),
      counting.db.prepare('SELECT 2'),
      counting.db.prepare('SELECT 3'),
    ])
    expect(counting.count()).toBe(3)
    counting.reset()
    expect(counting.count()).toBe(0)
  })

  it('countingDb can stand in for env.DB in a worker', async () => {
    const counting = countingDb(env.DB)
    const user = await seedUser(env.DB, { email: 'riandra@weaveward.com' })
    const cookie = (await insertSession(env.DB, user.id)).cookie
    const response = await makeWorker().fetch(getRequest('/api/health', { cookie }), undefined, {
      ...env,
      DB: counting.db,
    })
    expect(response.status).toBe(200)
    expect(counting.count()).toBe(1)
  })

  it('fakeFetch serves scripted sequences and records calls', async () => {
    const fetcher = fakeFetch({ 'https://a.example/': [{ status: 500 }, { body: 'ok' }] })
    expect((await fetcher('https://a.example/')).status).toBe(500)
    expect(await (await fetcher('https://a.example/')).text()).toBe('ok')
    expect(await (await fetcher('https://a.example/')).text()).toBe('ok')
    expect(fetcher.count('https://a.example/')).toBe(3)
  })

  it('sequentialIds and seededRandom are deterministic', () => {
    const ids = sequentialIds()
    expect([ids.newId('msg'), ids.newId('msg'), ids.newId('cmp')]).toEqual([
      'msg_000001',
      'msg_000002',
      'cmp_000001',
    ])
    const a = seededRandom(42)
    const b = seededRandom(42)
    const values = [a(), a(), a()]
    expect([b(), b(), b()]).toEqual(values)
    expect(values.every((value) => value >= 0 && value < 1)).toBe(true)
  })
})
