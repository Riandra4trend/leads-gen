import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { DAY_MS } from '../../src/lib/time'
import { insertSession, seedUser, TEST_PASSWORD } from '../support/auth'
import { fixedClock, TEST_NOW } from '../support/clock'
import { resetDb } from '../support/db'
import { formRequest, sameOrigin } from '../support/requests'
import { makeWorker, spaAssets, testEnv, toRequest, type TestWorker } from '../support/worker'

const UNAUTHENTICATED = { error: 'authentication required', code: 'unauthenticated' }
const CLEARED = '__Host-lg_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax'
const GARBAGE = '__Host-lg_session=not-a-real-token'

type Credential = { label: string; cookie: () => Promise<string | null>; clears: boolean }

let worker: TestWorker
let userId: string

function request(method: string, path: string, cookie: string | null) {
  const headers: Record<string, string> = cookie === null ? {} : { cookie }
  const init =
    method === 'GET' || method === 'HEAD' ? { method, headers } : sameOrigin({ method, headers })
  return toRequest(path, init)
}

const ANONYMOUS: Credential[] = [
  { label: 'no cookie', cookie: async () => null, clears: false },
  { label: 'a garbage cookie', cookie: async () => GARBAGE, clears: true },
  {
    label: 'an expired session',
    cookie: async () =>
      (
        await insertSession(env.DB, userId, {
          now: TEST_NOW - 10 * DAY_MS,
          expiresAt: TEST_NOW - DAY_MS,
        })
      ).cookie,
    clears: true,
  },
  {
    label: 'a revoked session',
    cookie: async () => {
      const session = await insertSession(env.DB, userId, { now: TEST_NOW })
      await env.DB.prepare('DELETE FROM sessions WHERE id = ?1').bind(session.sessionId).run()
      return session.cookie
    },
    clears: true,
  },
]

describe('gate without a valid session', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    worker = makeWorker({ clock: fixedClock(TEST_NOW) })
    userId = (await seedUser(env.DB, { email: 'riandra@weaveward.com', now: TEST_NOW })).id
  })

  describe.each(ANONYMOUS)('with $label', ({ cookie, clears }) => {
    function expectCleared(response: Response) {
      expect(response.headers.get('Set-Cookie')).toBe(clears ? CLEARED : null)
    }

    it('serves the login page on GET and HEAD /login', async () => {
      const value = await cookie()
      const get = await worker.fetch(request('GET', '/login', value))
      expect(get.status).toBe(200)
      expect(get.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
      expectCleared(get)
      const head = await worker.fetch(request('HEAD', '/login', value))
      expect(head.status).toBe(200)
      expect(await head.text()).toBe('')
    })

    it('processes POST /login', async () => {
      const value = await cookie()
      const response = await worker.fetch(
        formRequest(
          '/login',
          { email: 'riandra@weaveward.com', password: 'wrong' },
          value === null ? {} : { cookie: value },
        ),
      )
      expect(response.status).toBe(401)
    })

    it('hands the webhook to its router (Svix, not the session)', async () => {
      const response = await worker.fetch(request('POST', '/api/webhooks/resend', await cookie()))
      // The gate would answer 401; the router's Svix check rejects the unsigned request instead.
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({
        error: 'invalid signature',
        code: 'validation_failed',
      })
    })

    it('serves robots.txt', async () => {
      const response = await worker.fetch(request('GET', '/robots.txt', await cookie()))
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('User-agent: *\nDisallow: /\n')
    })

    it.each(['/api/health', '/api/settings', '/api/activity', '/api/nope', '/api'])(
      'answers 401 JSON for GET %s',
      async (path) => {
        const response = await worker.fetch(request('GET', path, await cookie()))
        expect(response.status).toBe(401)
        expect(await response.json()).toEqual(UNAUTHENTICATED)
        expectCleared(response)
      },
    )

    it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('answers 401 JSON for %s on /api/*', async (m) => {
      const response = await worker.fetch(request(m, '/api/hunt', await cookie()))
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual(UNAUTHENTICATED)
    })

    it.each([
      ['/', '/login?next=%2F'],
      ['/explore', '/login?next=%2Fexplore'],
      ['/mail/inbox?id=1&view=all', '/login?next=%2Fmail%2Finbox%3Fid%3D1%26view%3Dall'],
      ['/assets/index-abc123.js', '/login?next=%2Fassets%2Findex-abc123.js'],
      ['/favicon.svg', '/login?next=%2Ffavicon.svg'],
    ])('redirects GET %s to the login page', async (path, location) => {
      for (const method of ['GET', 'HEAD']) {
        const response = await worker.fetch(request(method, path, await cookie()))
        expect(response.status).toBe(302)
        expect(response.headers.get('Location')).toBe(location)
        expectCleared(response)
      }
    })

    it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
      'answers 401 JSON for %s on a page path',
      async (method) => {
        const response = await worker.fetch(request(method, '/explore', await cookie()))
        expect(response.status).toBe(401)
        expect(await response.json()).toEqual(UNAUTHENTICATED)
      },
    )
  })
})

describe('gate with a valid session', () => {
  let cookie: string

  beforeEach(async () => {
    await resetDb(env.DB)
    worker = makeWorker({ clock: fixedClock(TEST_NOW) })
    userId = (await seedUser(env.DB, { email: 'riandra@weaveward.com', now: TEST_NOW })).id
    cookie = (await insertSession(env.DB, userId, { now: TEST_NOW })).cookie
  })

  it('redirects GET /login to the next path', async () => {
    const response = await worker.fetch(request('GET', '/login?next=%2Fhunt', cookie))
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe('/hunt')
  })

  it('still processes POST /login and mints a new session', async () => {
    const response = await worker.fetch(
      formRequest(
        '/login',
        { email: 'riandra@weaveward.com', password: TEST_PASSWORD },
        { cookie },
      ),
    )
    expect(response.status).toBe(303)
    expect(response.headers.get('Set-Cookie')).toMatch(/^__Host-lg_session=[A-Za-z0-9_-]{43};/)
  })

  it('ignores the cookie on the webhook', async () => {
    const response = await worker.fetch(request('POST', '/api/webhooks/resend', cookie))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid signature' })
    // A session never stands in for the signature: without a secret the webhook stays closed.
    const unconfigured = await worker.fetch(
      request('POST', '/api/webhooks/resend', cookie),
      undefined,
      testEnv({ RESEND_WEBHOOK_SECRET: '' }),
    )
    expect(unconfigured.status).toBe(503)
    expect(await unconfigured.json()).toEqual({
      error: 'webhook not configured',
      code: 'not_configured',
    })
  })

  it('routes /api requests: known path, unknown path, wrong method', async () => {
    const health = await worker.fetch(request('GET', '/api/health', cookie))
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: 'ok' })

    for (const path of ['/api/nope', '/api', '/api/does-not-exist/at/all']) {
      const missing = await worker.fetch(request('GET', path, cookie))
      expect(missing.status).toBe(404)
      expect(await missing.json()).toEqual({ error: 'not found', code: 'not_found' })
    }

    const wrongMethod = await worker.fetch(request('DELETE', '/api/health', cookie))
    expect(wrongMethod.status).toBe(405)
    expect(wrongMethod.headers.get('Allow')).toBe('GET, HEAD')
    expect(await wrongMethod.json()).toEqual({
      error: 'method not allowed',
      code: 'method_not_allowed',
    })
  })

  it('serves page paths from ASSETS with the SPA fallback', async () => {
    for (const path of ['/', '/explore', '/mail/inbox']) {
      const response = await worker.fetch(request('GET', path, cookie))
      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toMatch(/^text\/html/)
    }
  })

  it('serves hashed bundles and other files through ASSETS', async () => {
    const assetsEnv = testEnv({ ASSETS: spaAssets() })
    const bundle = await worker.fetch(
      request('GET', '/assets/index-abc123.js', cookie),
      undefined,
      assetsEnv,
    )
    expect(bundle.status).toBe(200)
    expect(await bundle.text()).toBe('console.log(1)')
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
    'answers 405 JSON for %s on a page path',
    async (method) => {
      const response = await worker.fetch(request(method, '/explore', cookie))
      expect(response.status).toBe(405)
      expect(response.headers.get('Allow')).toBe('GET, HEAD')
      expect(await response.json()).toEqual({
        error: 'method not allowed',
        code: 'method_not_allowed',
      })
    },
  )

  it('answers 405 for other methods on /login and /robots.txt', async () => {
    const login = await worker.fetch(request('PUT', '/login', cookie))
    expect(login.status).toBe(405)
    expect(login.headers.get('Allow')).toBe('GET, POST, HEAD')
    const robots = await worker.fetch(request('POST', '/robots.txt', cookie))
    expect(robots.status).toBe(405)
  })
})
