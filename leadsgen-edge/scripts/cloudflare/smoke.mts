import { randomUUID } from 'node:crypto'
import { CliError, messageOf, parseCli, requireString, runCli } from '../lib/args.mts'
import { redact } from '../lib/redact.mts'
import { svixSignature } from '../lib/svix.mts'

const USAGE = `Usage: pnpm smoke -- --base <origin> [--login] [--webhook]

Checks a running leadsgen-edge (production or wrangler dev) from outside: the login page, the gate,
CSRF, the webhook guard and robots.txt. Browser-style requests carry Origin: <base>, plus
Sec-Fetch-Site: same-origin on POSTs; webhook requests carry neither, like Resend's. Only reads,
except the opt-in checks:
  --login    signs in with LEADSGEN_SMOKE_EMAIL and LEADSGEN_SMOKE_PASSWORD, then signs out
             (local runs only, never in CI)
  --webhook  posts a signed fake email.delivered event, signed with RESEND_WEBHOOK_SECRET
Prints PASS, FAIL or WARN per check and exits 1 on any FAIL. Cookies and passwords are never printed.`

type Status = 'PASS' | 'FAIL' | 'WARN'
type Outcome = { status: Status; detail: string }
type JsonBody = Record<string, unknown> | null
type Caller = 'browser' | 'server'

const TIMEOUT_MS = 15_000
const EVIL_ORIGIN = 'https://evil.example'
const SESSION_COOKIE =
  /^__Host-lg_session=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax$/
const SPA_CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
]

const pass = (detail: string): Outcome => ({ status: 'PASS', detail })
const fail = (detail: string): Outcome => ({ status: 'FAIL', detail })
const warn = (detail: string): Outcome => ({ status: 'WARN', detail })

function verdict(problems: (string | false)[], success: string): Outcome {
  const found = problems.filter((problem): problem is string => problem !== false)
  return found.length === 0 ? pass(success) : fail(found.join('; '))
}

function normalizeBase(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new CliError('--base must be an origin such as https://sales.weaveward.com.', 2)
  }
  const origin = raw.replace(/\/$/, '')
  if (!/^https?:$/.test(url.protocol) || url.origin !== origin) {
    throw new CliError('--base must be an http(s) origin without a path.', 2)
  }
  return origin
}

function contentType(response: Response): string {
  return (response.headers.get('Content-Type') ?? '').toLowerCase()
}

async function readJson(response: Response): Promise<JsonBody> {
  try {
    const body: unknown = await response.json()
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

class SmokeRun {
  readonly base: string
  failures = 0

  constructor(base: string) {
    this.base = base
  }

  // Browsers send Sec-Fetch-Site: same-origin with their own POSTs. wrangler dev rewrites a localhost
  // Origin to the route host (http://sales.weaveward.com), so locally that header is what passes the
  // CSRF check, as for a user. A server caller (Resend) sends neither header.
  request(path: string, init: RequestInit = {}, caller: Caller = 'browser'): Promise<Response> {
    const headers = new Headers(init.headers)
    if (caller === 'browser') {
      if (!headers.has('Origin')) headers.set('Origin', this.base)
      const method = (init.method ?? 'GET').toUpperCase()
      const unsafe = method !== 'GET' && method !== 'HEAD'
      if (unsafe && !headers.has('Sec-Fetch-Site') && headers.get('Origin') === this.base) {
        headers.set('Sec-Fetch-Site', 'same-origin')
      }
    }
    return fetch(new URL(path, this.base), {
      ...init,
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  }

  async check(id: string, label: string, run: () => Promise<Outcome>): Promise<Outcome> {
    let outcome: Outcome
    try {
      outcome = await run()
    } catch (error) {
      outcome = fail(`request failed: ${messageOf(error)}`)
    }
    if (outcome.status === 'FAIL') this.failures++
    console.log(
      `${outcome.status.padEnd(4)} ${id.padStart(2)}  ${label}: ${redact(outcome.detail)}`,
    )
    return outcome
  }
}

async function loginPage(smoke: SmokeRun): Promise<Outcome> {
  const response = await smoke.request('/login')
  const body = await response.text()
  const csp = response.headers.get('Content-Security-Policy') ?? ''
  return verdict(
    [
      response.status !== 200 && `status ${response.status}`,
      !contentType(response).startsWith('text/html') && 'not text/html',
      !csp.startsWith("default-src 'none'") && "CSP does not start with default-src 'none'",
      !/'nonce-[A-Za-z0-9+/=]+'/.test(csp) && 'CSP has no nonce',
      !response.headers.has('Strict-Transport-Security') && 'no HSTS header',
      !body.includes('name="password"') && 'no password field',
      body.includes('/assets/') && 'the page references /assets/',
    ],
    '200 text/html, nonce CSP, HSTS, password form',
  )
}

async function redirectsToLogin(smoke: SmokeRun, path: string): Promise<Outcome> {
  const response = await smoke.request(path)
  const expected = `/login?next=${encodeURIComponent(path)}`
  const location = response.headers.get('Location')
  if (response.status === 302 && location === expected) return pass(`302 to ${expected}`)
  return fail(`expected 302 to ${expected}, got ${response.status} ${location ?? '(no Location)'}`)
}

async function apiNeedsLogin(smoke: SmokeRun): Promise<Outcome> {
  const problems: (string | false)[] = []
  for (const path of ['/api/health', '/api/settings']) {
    const response = await smoke.request(path)
    const body = await readJson(response)
    problems.push(
      response.status !== 401 && `${path} status ${response.status}`,
      body?.code !== 'unauthenticated' && `${path} code is not unauthenticated`,
      response.headers.get('Cache-Control') !== 'no-store' && `${path} is not no-store`,
    )
  }
  return verdict(problems, '401 unauthenticated, no-store')
}

// The Origin rule alone (no Sec-Fetch-Site, as from an old browser or a script), then the
// Sec-Fetch-Site rule that current browsers trigger.
const CROSS_SITE_VARIANTS: readonly [string, Record<string, string>][] = [
  ['Origin only', { Origin: EVIL_ORIGIN }],
  ['Sec-Fetch-Site: cross-site', { Origin: EVIL_ORIGIN, 'Sec-Fetch-Site': 'cross-site' }],
]

async function crossSiteRejected(smoke: SmokeRun): Promise<Outcome> {
  const problems: (string | false)[] = []
  for (const [variant, headers] of CROSS_SITE_VARIANTS) {
    const response = await smoke.request('/api/hunt', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: '{}',
    })
    const body = await readJson(response)
    problems.push(
      response.status !== 403 && `${variant}: status ${response.status}`,
      body?.code !== 'csrf_rejected' && `${variant}: code is not csrf_rejected`,
    )
  }
  return verdict(problems, '403 csrf_rejected, with and without Sec-Fetch-Site')
}

// Resend calls from a server, without Origin or Sec-Fetch-Site, so this also proves the endpoint is
// exempt from the CSRF rule.
async function unsignedWebhook(smoke: SmokeRun): Promise<Outcome> {
  const response = await smoke.request(
    '/api/webhooks/resend',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    'server',
  )
  if (response.status === 400) return pass('400 without Svix headers')
  if (response.status === 503) return warn('503: RESEND_WEBHOOK_SECRET is not set yet')
  if (response.status === 403) return fail('403: the webhook is not exempt from the CSRF rule')
  return fail(`expected 400, got ${response.status}`)
}

async function robots(smoke: SmokeRun): Promise<Outcome> {
  const response = await smoke.request('/robots.txt')
  const body = await response.text()
  return verdict(
    [
      response.status !== 200 && `status ${response.status}`,
      !body.includes('Disallow: /') && 'no "Disallow: /"',
    ],
    '200 with Disallow: /',
  )
}

async function signIn(smoke: SmokeRun, email: string, password: string) {
  const response = await smoke.request('/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email, password, next: '/' }).toString(),
  })
  const cookies = response.headers.getSetCookie()
  const match = cookies.length === 1 ? SESSION_COOKIE.exec(cookies[0]) : null
  const outcome = verdict(
    [
      response.status !== 303 && `status ${response.status}`,
      match === null && 'the session cookie is missing or its attributes differ',
    ],
    '303 with __Host-lg_session; Path=/; Max-Age=2592000; Secure; HttpOnly; SameSite=Lax',
  )
  return { outcome, cookie: match === null ? null : `__Host-lg_session=${match[1]}` }
}

async function signedInChecks(smoke: SmokeRun, email: string, password: string): Promise<void> {
  const state: { cookie: string | null } = { cookie: null }
  await smoke.check('9', 'POST /login', async () => {
    const result = await signIn(smoke, email, password)
    state.cookie = result.cookie
    return result.outcome
  })
  const session = state.cookie
  const skipped = () => Promise.resolve(fail('skipped: sign-in failed'))
  const withCookie = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    headers.set('Cookie', session ?? '')
    return smoke.request(path, { ...init, headers })
  }

  await smoke.check('10', 'GET /api/settings', async () => {
    if (session === null) return skipped()
    const response = await withCookie('/api/settings')
    const body = await readJson(response)
    const capabilities = Array.isArray(body?.capabilities) ? body.capabilities : []
    return verdict(
      [
        response.status !== 200 && `status ${response.status}`,
        !capabilities.includes('auth') && 'capabilities lack auth',
        !capabilities.includes('mail') && 'capabilities lack mail',
      ],
      '200 with capabilities auth and mail',
    )
  })
  await smoke.check('11', 'GET /', async () => {
    if (session === null) return skipped()
    const response = await withCookie('/')
    await response.body?.cancel()
    const csp = response.headers.get('Content-Security-Policy') ?? ''
    return verdict(
      [
        response.status !== 200 && `status ${response.status}`,
        !contentType(response).startsWith('text/html') && 'not text/html',
        !SPA_CSP_DIRECTIVES.every((directive) => csp.includes(directive)) && 'not the SPA CSP',
        response.headers.get('Cache-Control') !== 'no-store' && 'not no-store',
      ],
      '200 SPA shell, SPA CSP, no-store',
    )
  })
  await smoke.check('12', 'GET /api/mail/quota', async () => {
    if (session === null) return skipped()
    const response = await withCookie('/api/mail/quota')
    await response.body?.cancel()
    return response.status === 200 ? pass('200') : fail(`status ${response.status}`)
  })
  await smoke.check('13', 'POST /api/auth/logout', async () => {
    if (session === null) return skipped()
    const response = await withCookie('/api/auth/logout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    await response.body?.cancel()
    return response.status === 200 ? pass('200') : fail(`status ${response.status}`)
  })
  await smoke.check('14', 'GET /api/settings with the old cookie', async () => {
    if (session === null) return skipped()
    const response = await withCookie('/api/settings')
    await response.body?.cancel()
    return response.status === 401 ? pass('401') : fail(`expected 401, got ${response.status}`)
  })
}

async function signedWebhook(smoke: SmokeRun, secret: string): Promise<Outcome> {
  const now = new Date()
  const body = JSON.stringify({
    type: 'email.delivered',
    created_at: now.toISOString(),
    data: {
      email_id: randomUUID(),
      created_at: now.toISOString(),
      from: 'Smoke Test <smoke@weaveward.com>',
      to: ['smoke-test@example.com'],
      subject: 'leadsgen smoke test',
    },
  })
  const id = `msg_smoke_${randomUUID()}`
  const timestamp = String(Math.floor(now.getTime() / 1000))
  const response = await smoke.request(
    '/api/webhooks/resend',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': id,
        'svix-timestamp': timestamp,
        'svix-signature': await svixSignature(secret, id, timestamp, body),
      },
      body,
    },
    'server',
  )
  await response.body?.cancel()
  return response.status === 200
    ? pass('200 for an unknown email id')
    : fail(`status ${response.status}`)
}

async function main(): Promise<void> {
  const values = parseCli(
    { base: { type: 'string' }, login: { type: 'boolean' }, webhook: { type: 'boolean' } },
    USAGE,
  )
  const base = normalizeBase(requireString(values.base, '--base'))
  if (values.login && process.env.CI) {
    throw new CliError('--login is for local runs only; CI never signs in.', 2)
  }
  const email = process.env.LEADSGEN_SMOKE_EMAIL ?? ''
  const password = process.env.LEADSGEN_SMOKE_PASSWORD ?? ''
  if (values.login && (email === '' || password === '')) {
    throw new CliError('--login needs LEADSGEN_SMOKE_EMAIL and LEADSGEN_SMOKE_PASSWORD.', 2)
  }
  const webhookSecret = (process.env.RESEND_WEBHOOK_SECRET ?? '').trim().split(/\s+/)[0]
  if (values.webhook && !webhookSecret.startsWith('whsec_')) {
    throw new CliError('--webhook needs RESEND_WEBHOOK_SECRET (a whsec_... value).', 2)
  }

  console.log(`Smoke test against ${base}`)
  const smoke = new SmokeRun(base)
  await smoke.check('1', 'GET /login', () => loginPage(smoke))
  await smoke.check('2', 'GET /', () => redirectsToLogin(smoke, '/'))
  await smoke.check('3', 'GET /mail/inbox', () => redirectsToLogin(smoke, '/mail/inbox'))
  await smoke.check('4', 'GET /assets/probe.js', () => redirectsToLogin(smoke, '/assets/probe.js'))
  await smoke.check('5', 'GET /api/health and /api/settings', () => apiNeedsLogin(smoke))
  await smoke.check('6', 'POST /api/hunt from another origin', () => crossSiteRejected(smoke))
  await smoke.check('7', 'POST /api/webhooks/resend unsigned', () => unsignedWebhook(smoke))
  await smoke.check('8', 'GET /robots.txt', () => robots(smoke))
  if (values.login) await signedInChecks(smoke, email, password)
  if (values.webhook) {
    await smoke.check('15', 'POST /api/webhooks/resend signed', () =>
      signedWebhook(smoke, webhookSecret),
    )
  }

  if (smoke.failures > 0) throw new CliError(`${smoke.failures} check(s) failed.`)
  console.log('All checks passed (WARN lines need attention but do not fail the run).')
}

await runCli(main, redact)
