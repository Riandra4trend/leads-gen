import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { readConfig } from '../../src/config'
import { isTrustedUnsafeRequest } from '../../src/security/csrf'
import { insertSession, seedUser } from '../support/auth'
import { fixedClock, TEST_NOW } from '../support/clock'
import { resetDb } from '../support/db'
import { makeWorker, testEnv, toRequest, type TestWorker } from '../support/worker'

const ALLOWED_ORIGIN = 'https://sales.weaveward.com'
const SITES = ['same-origin', 'same-site', 'cross-site', 'none', null] as const
const ORIGINS = [ALLOWED_ORIGIN, 'https://evil.example', null] as const
const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const

type Site = (typeof SITES)[number]
type Origin = (typeof ORIGINS)[number]

function trusted(site: Site, origin: Origin): boolean {
  if (site !== null) return site === 'same-origin'
  return origin === ALLOWED_ORIGIN
}

function headersFor(site: Site, origin: Origin): Record<string, string> {
  const headers: Record<string, string> = {}
  if (site !== null) headers['sec-fetch-site'] = site
  if (origin !== null) headers.origin = origin
  return headers
}

const MATRIX = METHODS.flatMap((method) =>
  SITES.flatMap((site) => ORIGINS.map((origin) => ({ method, site, origin }))),
)

let worker: TestWorker

describe('CSRF rule', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    worker = makeWorker({ clock: fixedClock(TEST_NOW) })
  })

  it.each(MATRIX)('$method with Sec-Fetch-Site=$site and Origin=$origin', async (row) => {
    const request = toRequest('/api/anything', {
      method: row.method,
      headers: headersFor(row.site, row.origin),
    })
    expect(isTrustedUnsafeRequest(request, readConfig(env))).toBe(trusted(row.site, row.origin))
    const response = await worker.fetch(request)
    if (trusted(row.site, row.origin)) {
      expect(response.status).toBe(401)
    } else {
      expect(response.status).toBe(403)
      expect(await response.json()).toEqual({
        error: 'cross-site request blocked',
        code: 'csrf_rejected',
      })
    }
  })

  it('accepts extra origins from EXTRA_ORIGINS', async () => {
    const devEnv = testEnv({ EXTRA_ORIGINS: 'http://localhost:5173' })
    const request = toRequest('/api/anything', {
      method: 'POST',
      headers: { origin: 'http://localhost:5173' },
    })
    expect(isTrustedUnsafeRequest(request, readConfig(devEnv))).toBe(true)
    expect((await worker.fetch(request, undefined, devEnv)).status).toBe(401)
  })

  it('leaves safe methods alone', async () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      const response = await worker.fetch(
        toRequest('/api/anything', { method, headers: { 'sec-fetch-site': 'cross-site' } }),
      )
      expect(response.status).toBe(401)
    }
  })

  it('exempts only POST /api/webhooks/resend', async () => {
    const crossSite = { 'sec-fetch-site': 'cross-site' }
    const webhook = await worker.fetch(
      toRequest('/api/webhooks/resend', { method: 'POST', headers: crossSite, body: '{}' }),
    )
    // Past CSRF and the session gate, the unsigned body reaches the Svix check.
    expect(webhook.status).toBe(400)
    expect(await webhook.json()).toEqual({ error: 'invalid signature', code: 'validation_failed' })
    const otherMethod = await worker.fetch(
      toRequest('/api/webhooks/resend', { method: 'PUT', headers: crossSite }),
    )
    expect(otherMethod.status).toBe(403)
  })

  it('answers a cross-site page POST with 403 JSON', async () => {
    const response = await worker.fetch(
      toRequest('/explore', { method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }),
    )
    expect(response.status).toBe(403)
  })

  it('rejects a JSON endpoint body sent as text/plain with 415', async () => {
    const user = await seedUser(env.DB, { email: 'riandra@weaveward.com', now: TEST_NOW })
    const session = await insertSession(env.DB, user.id, { now: TEST_NOW })
    const response = await worker.fetch(
      toRequest('/api/auth/logout', {
        method: 'POST',
        headers: {
          cookie: session.cookie,
          'sec-fetch-site': 'same-origin',
          'content-type': 'text/plain',
        },
        body: '{}',
      }),
    )
    expect(response.status).toBe(415)
    expect(await response.json()).toMatchObject({ code: 'unsupported_media_type' })
  })
})
