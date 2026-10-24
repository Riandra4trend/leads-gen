import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ipKey } from '../../src/auth/client-ip'
import { safeNext } from '../../src/auth/next-param'
import { sessionIdFromToken } from '../../src/auth/sessions'
import { cookieFromSetCookie, seedUser, TEST_PASSWORD } from '../support/auth'
import { fixedClock, TEST_NOW, type FixedClock } from '../support/clock'
import { countRows, resetDb } from '../support/db'
import { formRequest, getRequest } from '../support/requests'
import { makeWorker, toRequest, type TestWorker } from '../support/worker'

const COOKIE_FORMAT =
  /^__Host-lg_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax$/
const APP = 'https://sales.weaveward.com'

let clock: FixedClock
let worker: TestWorker

function login(fields: Record<string, string>, options: { ip?: string } = {}) {
  return worker.fetch(formRequest('/login', fields, options))
}

function normalizedPage(html: string): string {
  return html.replace(/nonce="[^"]*"/g, 'nonce=""').replace(/id="email"[^>]*>/, 'id="email">')
}

async function insertFailures(count: number, values: { email?: string; ip: string }) {
  for (let i = 0; i < count; i++) {
    await env.DB.prepare(
      "INSERT INTO auth_failures (kind, email, ip_key, created_at) VALUES ('login', ?1, ?2, ?3)",
    )
      .bind(values.email ?? `probe${i}@example.com`, values.ip, clock.now() - 1000)
      .run()
  }
}

describe('GET /login', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    clock = fixedClock(TEST_NOW)
    worker = makeWorker({ clock })
  })

  it('renders a self-contained page with a nonce CSP and no SPA assets', async () => {
    const response = await worker.fetch('/login?next=%2Fmail%2Finbox')
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const csp = response.headers.get('Content-Security-Policy') ?? ''
    expect(csp).toMatch(/^default-src 'none'; style-src 'nonce-[A-Za-z0-9+/=]+'/)
    const html = await response.text()
    expect(html).not.toContain('/assets/')
    expect(html).toContain('<meta name="robots" content="noindex,nofollow">')
    expect(html).toContain('name="password"')
    expect(html).toContain('value="/mail/inbox"')
    expect(html).toContain('href="data:image/svg+xml,')
  })

  it('redirects a signed-in visitor to the sanitized next path', async () => {
    const user = await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
    const signIn = await login({ email: user.email, password: TEST_PASSWORD })
    const cookie = cookieFromSetCookie(signIn.headers.get('Set-Cookie'))
    const response = await worker.fetch(getRequest('/login?next=%2Fexplore%3Fq%3Dai', { cookie }))
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe('/explore?q=ai')
    const unsafe = await worker.fetch(getRequest('/login?next=%2F%2Fevil.com', { cookie }))
    expect(unsafe.headers.get('Location')).toBe('/')
  })
})

describe('POST /login', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    clock = fixedClock(TEST_NOW)
    worker = makeWorker({ clock })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('mints a session cookie with the exact attributes and stores only its hash', async () => {
    const user = await seedUser(env.DB, {
      email: 'riandra@weaveward.com',
      name: 'Riandra Diva',
      now: clock.now(),
    })
    const response = await login({ email: ' Riandra@Weaveward.com ', password: TEST_PASSWORD })
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe('/')
    const setCookie = response.headers.get('Set-Cookie') ?? ''
    expect(setCookie).toMatch(COOKIE_FORMAT)
    const token = cookieFromSetCookie(setCookie).split('=')[1]
    const session = await env.DB.prepare(
      'SELECT id, user_id, expires_at, absolute_expires_at FROM sessions',
    ).first<{ id: string; user_id: string; expires_at: number; absolute_expires_at: number }>()
    expect(session).toEqual({
      id: await sessionIdFromToken(token),
      user_id: user.id,
      expires_at: clock.now() + 7 * 86_400_000,
      absolute_expires_at: clock.now() + 30 * 86_400_000,
    })
    const audit = await env.DB.prepare('SELECT action, actor_user_id, summary FROM audit_log').all()
    expect(audit.results).toEqual([
      { action: 'auth.login', actor_user_id: user.id, summary: 'Riandra Diva signed in' },
    ])
    const lastLogin = await env.DB.prepare('SELECT last_login_at FROM users WHERE id = ?1')
      .bind(user.id)
      .first<{ last_login_at: number }>()
    expect(lastLogin?.last_login_at).toBe(clock.now())
  })

  it.each([
    ['//evil.com', '/'],
    ['/\\evil.com', '/'],
    ['https://evil.com', '/'],
    ['/login', '/'],
    ['/api/x', '/'],
    ['/%0d%0aSet-Cookie:x', '/'],
    ['/\r\nSet-Cookie:x', '/'],
    ['', '/'],
    ['/mail/inbox?id=1', '/mail/inbox?id=1'],
  ])('sanitizes next=%j to %j', async (next, expected) => {
    await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
    const response = await login({ email: 'riandra@weaveward.com', password: TEST_PASSWORD, next })
    expect(response.status).toBe(303)
    expect(response.headers.get('Location')).toBe(expected)
    expect(safeNext(next, APP)).toBe(expected)
  })

  it('answers a wrong password and an unknown account identically', async () => {
    await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
    const wrong = await login({ email: 'riandra@weaveward.com', password: 'not the password' })
    const unknown = await login({ email: 'nobody@weaveward.com', password: 'not the password' })
    expect(wrong.status).toBe(401)
    expect(unknown.status).toBe(401)
    const wrongHtml = await wrong.text()
    expect(wrongHtml).toContain('role="alert">Email or password is incorrect.</div>')
    expect(wrongHtml).toContain('value="riandra@weaveward.com"')
    expect(wrongHtml).not.toContain('not the password')
    expect(normalizedPage(wrongHtml)).toBe(normalizedPage(await unknown.text()))
    expect(await countRows(env.DB, 'auth_failures')).toBe(2)
    const actions = await env.DB.prepare('SELECT action, summary FROM audit_log ORDER BY id').all()
    expect(actions.results).toEqual([
      { action: 'auth.login_failed', summary: 'Failed sign-in for riandra@weaveward.com' },
      { action: 'auth.login_failed', summary: 'Failed sign-in for nobody@weaveward.com' },
    ])
  })

  it('escapes the echoed email', async () => {
    const response = await login({ email: '"><script>x</script>@a.co', password: 'pw' })
    const html = await response.text()
    expect(html).toContain('value="&quot;&gt;&lt;script&gt;x&lt;/script&gt;@a.co"')
    expect(html).not.toContain('<script>x</script>')
  })

  it('rejects malformed input without touching the database', async () => {
    const cases = [
      { email: 'no-at-sign', password: 'pw' },
      { email: 'a@b.co', password: '' },
      { email: 'a@b.co', password: 'x'.repeat(1025) },
      { email: `${'a'.repeat(250)}@b.co`, password: 'pw' },
    ]
    for (const fields of cases) expect((await login(fields)).status).toBe(401)
    expect(await countRows(env.DB, 'auth_failures')).toBe(0)
    expect(await countRows(env.DB, 'audit_log')).toBe(0)
  })

  it('answers 413 above 4 KiB', async () => {
    const response = await login({ email: 'a@b.co', password: 'x'.repeat(5000) })
    expect(response.status).toBe(413)
  })

  it('blocks the 6th failure for one email with Retry-After and no PBKDF2', async () => {
    await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
    for (let i = 0; i < 5; i++) {
      const response = await login({ email: 'riandra@weaveward.com', password: `guess ${i}` })
      expect(response.status).toBe(401)
      clock.advance(60_000)
    }
    const derive = vi.spyOn(crypto.subtle, 'deriveBits')
    const blocked = await login({ email: 'riandra@weaveward.com', password: TEST_PASSWORD })
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBe('600')
    expect(await blocked.text()).toContain('Too many sign-in attempts. Try again in 10 minutes.')
    expect(derive).not.toHaveBeenCalled()
    expect(await countRows(env.DB, 'auth_failures')).toBe(5)
    expect(await countRows(env.DB, 'sessions')).toBe(0)
  })

  it('lets the account in again once the window has passed', async () => {
    await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
    await insertFailures(5, { email: 'riandra@weaveward.com', ip: 'unknown' })
    expect((await login({ email: 'riandra@weaveward.com', password: TEST_PASSWORD })).status).toBe(
      429,
    )
    clock.advance(15 * 60_000)
    expect((await login({ email: 'riandra@weaveward.com', password: TEST_PASSWORD })).status).toBe(
      303,
    )
  })

  it('blocks the 21st failure from one IP', async () => {
    await insertFailures(20, { ip: '203.0.113.7' })
    const blocked = await login(
      { email: 'fresh@weaveward.com', password: 'pw' },
      { ip: '203.0.113.7' },
    )
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBe('900')
    const otherIp = await login(
      { email: 'fresh@weaveward.com', password: 'pw' },
      { ip: '203.0.113.8' },
    )
    expect(otherIp.status).toBe(401)
  })

  it('shares one counter across an IPv6 /64', async () => {
    const key = ipKey(toRequest('/', { headers: { 'cf-connecting-ip': '2001:db8:1:2::1' } }))
    expect(key).toBe('2001:db8:1:2::/64')
    await insertFailures(20, { ip: key })
    const sameNetwork = await login(
      { email: 'fresh@weaveward.com', password: 'pw' },
      { ip: '2001:0db8:0001:0002:ffff:ffff:ffff:fffe' },
    )
    expect(sameNetwork.status).toBe(429)
    const otherNetwork = await login(
      { email: 'fresh@weaveward.com', password: 'pw' },
      { ip: '2001:db8:1:3::1' },
    )
    expect(otherNetwork.status).toBe(401)
  })

  it('rejects a disabled user even with the right password', async () => {
    await seedUser(env.DB, { email: 'gone@weaveward.com', disabled: true, now: clock.now() })
    const response = await login({ email: 'gone@weaveward.com', password: TEST_PASSWORD })
    expect(response.status).toBe(401)
    expect(await countRows(env.DB, 'sessions')).toBe(0)
  })

  it('blocks a cross-site form post with the 403 page', async () => {
    await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
    const response = await worker.fetch(
      formRequest(
        '/login',
        { email: 'riandra@weaveward.com', password: TEST_PASSWORD },
        { headers: { 'sec-fetch-site': 'cross-site' } },
      ),
    )
    expect(response.status).toBe(403)
    expect(await response.text()).toContain(
      'This sign-in request was blocked. Reload the page and try again.',
    )
    expect(await countRows(env.DB, 'sessions')).toBe(0)
  })

  it('always mints a fresh session even when a cookie is presented', async () => {
    await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
    const first = await login({ email: 'riandra@weaveward.com', password: TEST_PASSWORD })
    const cookie = cookieFromSetCookie(first.headers.get('Set-Cookie'))
    const second = await worker.fetch(
      formRequest(
        '/login',
        { email: 'riandra@weaveward.com', password: TEST_PASSWORD },
        { cookie },
      ),
    )
    expect(second.status).toBe(303)
    expect(cookieFromSetCookie(second.headers.get('Set-Cookie'))).not.toBe(cookie)
    expect(await countRows(env.DB, 'sessions')).toBe(2)
  })
})
