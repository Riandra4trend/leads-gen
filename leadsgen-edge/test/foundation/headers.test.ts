import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AppBindings } from '../../src/contracts/http'
import { downloadHeaders } from '../../src/lib/http'
import {
  API_CSP,
  BASE_HEADERS,
  DOWNLOAD_CSP,
  securityHeadersMiddleware,
  SPA_CSP,
} from '../../src/security/headers'
import { insertSession, seedUser } from '../support/auth'
import { fixedClock, TEST_NOW } from '../support/clock'
import { resetDb } from '../support/db'
import { getRequest } from '../support/requests'
import { makeWorker, spaAssets, testEnv, type TestWorker } from '../support/worker'

const EXPECTED_SPA_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"

let worker: TestWorker
let cookie: string

function expectBaseHeaders(response: Response) {
  expect(response.headers.get('Strict-Transport-Security')).toBe('max-age=31536000')
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(response.headers.get('Referrer-Policy')).toBe('same-origin')
  expect(response.headers.get('X-Frame-Options')).toBe('DENY')
  expect(response.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin')
  expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
  expect(response.headers.get('Permissions-Policy')).toBe(
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  )
  expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
}

describe('security headers', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    worker = makeWorker({ clock: fixedClock(TEST_NOW) })
    const user = await seedUser(env.DB, { email: 'riandra@weaveward.com', now: TEST_NOW })
    cookie = (await insertSession(env.DB, user.id, { now: TEST_NOW })).cookie
  })

  it('defines the documented CSP strings', () => {
    expect(SPA_CSP).toBe(EXPECTED_SPA_CSP)
    expect(API_CSP).toBe("default-src 'none'; frame-ancestors 'none'")
    expect(DOWNLOAD_CSP).toBe("default-src 'none'; sandbox")
    expect(Object.keys(BASE_HEADERS)).toHaveLength(8)
  })

  it('login page: nonce CSP matching the inline tags, new nonce per response', async () => {
    const first = await worker.fetch('/login')
    const second = await worker.fetch('/login')
    expectBaseHeaders(first)
    const csp = first.headers.get('Content-Security-Policy') ?? ''
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1] ?? ''
    expect(csp).toBe(
      `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; ` +
        "form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    )
    expect(atob(nonce)).toHaveLength(16)
    const html = await first.text()
    expect(html).toContain(`<script nonce="${nonce}">`)
    expect(html).toContain(`<style nonce="${nonce}">`)
    expect(first.headers.get('Cache-Control')).toBe('no-store')
    expect(second.headers.get('Content-Security-Policy')).not.toBe(csp)
  })

  it('JSON responses use the api profile and no-store', async () => {
    for (const response of [
      await worker.fetch(getRequest('/api/health', { cookie })),
      await worker.fetch('/api/settings'),
      await worker.fetch(getRequest('/api/nope', { cookie })),
    ]) {
      expectBaseHeaders(response)
      expect(response.headers.get('Content-Security-Policy')).toBe(API_CSP)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(response.headers.get('Content-Type')).toMatch(/^application\/json/)
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull()
    }
  })

  it('redirects carry no CSP and no-store', async () => {
    const response = await worker.fetch('/mail/inbox')
    expect(response.status).toBe(302)
    expectBaseHeaders(response)
    expect(response.headers.get('Content-Security-Policy')).toBeNull()
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('500 responses keep the headers and hide internals', async () => {
    const failing = makeWorker({
      clock: fixedClock(TEST_NOW),
      leads: () => ({
        settingsCore: async () => {
          throw new Error('secret stack detail')
        },
      }),
    })
    const api = await failing.fetch(getRequest('/api/settings', { cookie }))
    expect(api.status).toBe(500)
    expectBaseHeaders(api)
    expect(api.headers.get('Content-Security-Policy')).toBe(API_CSP)
    const body = (await api.json()) as {
      error: string
      code: string
      details: { request_id: string }
    }
    expect(body).toEqual({
      error: 'internal error',
      code: 'internal',
      details: { request_id: expect.any(String) },
    })

    const brokenAssets = testEnv({
      ASSETS: {
        fetch: async () => {
          throw new Error('assets exploded')
        },
      } as unknown as Fetcher,
    })
    const page = await worker.fetch(getRequest('/explore', { cookie }), undefined, brokenAssets)
    expect(page.status).toBe(500)
    expectBaseHeaders(page)
    expect(page.headers.get('Content-Type')).toMatch(/^text\/html/)
    expect(page.headers.get('Content-Security-Policy')).toBe(API_CSP)
    expect(await page.text()).not.toContain('assets exploded')
  })

  it('SPA HTML gets the spa profile and no-store', async () => {
    const assetsEnv = testEnv({ ASSETS: spaAssets() })
    for (const path of ['/', '/mail/inbox']) {
      const response = await worker.fetch(getRequest(path, { cookie }), undefined, assetsEnv)
      expect(response.status).toBe(200)
      expectBaseHeaders(response)
      expect(response.headers.get('Content-Security-Policy')).toBe(EXPECTED_SPA_CSP)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  })

  it('assets get the spa CSP and private caching by path', async () => {
    const assetsEnv = testEnv({ ASSETS: spaAssets() })
    const bundle = await worker.fetch(
      getRequest('/assets/index-abc123.js', { cookie }),
      undefined,
      assetsEnv,
    )
    expectBaseHeaders(bundle)
    expect(bundle.headers.get('Content-Security-Policy')).toBe(EXPECTED_SPA_CSP)
    expect(bundle.headers.get('Cache-Control')).toBe('private, max-age=31536000, immutable')
    const favicon = await worker.fetch(getRequest('/favicon.svg', { cookie }), undefined, assetsEnv)
    expect(favicon.headers.get('Cache-Control')).toBe('private, max-age=3600')
  })

  it('the real ASSETS binding serves the shell with the spa profile', async () => {
    const response = await worker.fetch(getRequest('/explore', { cookie }))
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Security-Policy')).toBe(EXPECTED_SPA_CSP)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('downloads get the sandbox CSP and private no-store caching', async () => {
    const app = new Hono<AppBindings>()
    app.use('*', securityHeadersMiddleware())
    app.get('/download', (c) =>
      c.body('JVBERg==', 200, downloadHeaders('resume.pdf', 'text/plain')),
    )
    const response = await app.request('https://sales.weaveward.com/download')
    expectBaseHeaders(response)
    expect(response.headers.get('Content-Security-Policy')).toBe(DOWNLOAD_CSP)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Content-Disposition')).toBe(
      'attachment; filename="resume.pdf"; filename*=UTF-8\'\'resume.pdf',
    )
  })

  it('robots.txt and 401 responses carry the base headers', async () => {
    const robots = await worker.fetch('/robots.txt')
    expectBaseHeaders(robots)
    expect(robots.headers.get('Content-Security-Policy')).toBe(API_CSP)
    const unauthenticated = await worker.fetch('/api/health')
    expect(unauthenticated.status).toBe(401)
    expectBaseHeaders(unauthenticated)
  })
})
