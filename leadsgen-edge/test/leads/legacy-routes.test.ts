import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Startup } from '../../src/leads/types'
import { countRows, resetDb } from '../support/db'
import type { FakeRouteSpec } from '../support/fake-fetch'
import { fakePipeline, type FakePipeline } from '../support/fake-pipeline'
import { getRequest, jsonRequest } from '../support/requests'
import { toRequest } from '../support/worker'
import {
  failingDb,
  GRACE,
  LEADS_NOW,
  leadsHarness,
  rustStartup,
  scenarioStartups,
  seedApplication,
  setupProfile,
  signIn,
  startupRoutes,
  storeBatch,
  type LeadsHarness,
} from './support'

const db = env.DB
let cookie: string

function harness(options: Parameters<typeof leadsHarness>[0] = {}): LeadsHarness {
  return leadsHarness(options)
}

async function get(h: LeadsHarness, path: string, headers: Record<string, string> = {}) {
  return h.worker.fetch(getRequest(path, { cookie, headers }), undefined, h.env)
}

async function send(h: LeadsHarness, path: string, body?: unknown, method = 'POST') {
  return h.worker.fetch(jsonRequest(path, { method, body, cookie }), undefined, h.env)
}

async function raw(
  h: LeadsHarness,
  path: string,
  body: string,
  contentType: string | null = 'application/json',
) {
  const headers: Record<string, string> = { 'sec-fetch-site': 'same-origin', cookie }
  if (contentType !== null) headers['content-type'] = contentType
  return h.worker.fetch(toRequest(path, { method: 'POST', headers, body }), undefined, h.env)
}

async function expectError(response: Response, status: number, error: string | RegExp) {
  expect(response.status).toBe(status)
  const body = (await response.json()) as { error: string }
  if (typeof error === 'string') expect(body).toEqual({ error })
  else expect(body.error).toMatch(error)
}

const BETA: Startup = rustStartup('beta', 'https://beta.com')
const EMAIL = { to: ' ceo@beta.com ', subject: 'Custom subject', body: 'Custom body' }

beforeEach(async () => {
  await resetDb(db)
  cookie = (await signIn(db)).cookie
})

describe('GET /api/health', () => {
  it('answers the Rust body behind the session gate (D1)', async () => {
    const h = harness()
    expect(await (await get(h, '/api/health')).text()).toBe('{"status":"ok"}')
    const anonymous = await h.worker.fetch(getRequest('/api/health'), undefined, h.env)
    expect(anonymous.status).toBe(401)
  })
})

describe('GET /api/batches', () => {
  it('serves the cached list newest first, refreshing meta.json when stale', async () => {
    const h = harness({
      routes: {
        'https://yc-oss.github.io/api/meta.json': {
          body: JSON.stringify({
            batches: {
              'winter-2025': { name: 'Winter 2025', count: 167 },
              'fall-2025': { name: 'Fall 2025', count: 152 },
              unspecified: { name: 'Unspecified', count: 3 },
            },
          }),
        },
      },
    })
    const response = await get(h, '/api/batches')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(
      '[{"slug":"fall-2025","name":"Fall 2025","count":152},{"slug":"winter-2025","name":"Winter 2025","count":167}]',
    )
    await get(h, '/api/batches')
    expect(h.fetch.calls).toHaveLength(1)
  })

  it('answers 502 with the Rust texts when there is no cached copy', async () => {
    const meta = 'https://yc-oss.github.io/api/meta.json'
    const cases: [FakeRouteSpec, string | RegExp][] = [
      [{ status: 404 }, `startup directory error: ${meta} not found`],
      [
        { error: 'connection reset' },
        `startup directory error: cannot reach ${meta}: connection reset`,
      ],
      [
        { status: 503 },
        `startup directory error: HTTP status server error (503 Service Unavailable) for url (${meta})`,
      ],
      [
        { status: 599 },
        `startup directory error: HTTP status server error (599 <unknown status code>) for url (${meta})`,
      ],
      [{ body: '{"batches":' }, /^startup directory error: unexpected YC meta payload: /],
    ]
    for (const [spec, error] of cases) {
      await expectError(
        await get(harness({ routes: { [meta]: spec } }), '/api/batches'),
        502,
        error,
      )
    }
  })

  it('needs a session and rejects other methods with 405 JSON', async () => {
    const h = harness()
    const anonymous = await h.worker.fetch(getRequest('/api/batches'), undefined, h.env)
    expect(anonymous.status).toBe(401)
    const wrong = await send(h, '/api/batches', {})
    expect(wrong.status).toBe(405)
    expect(wrong.headers.get('Allow')).toBe('GET, HEAD')
    expect(await wrong.json()).toEqual({ error: 'method not allowed', code: 'method_not_allowed' })
  })
})

describe('GET /api/startups', () => {
  beforeEach(async () => {
    await storeBatch(db, 'winter-2024', scenarioStartups(), LEADS_NOW)
  })

  it('returns the ExploreResult shape with null statuses present', async () => {
    await seedApplication(db, 'beta', 'SKIPPED')
    const response = await get(
      harness(),
      '/api/startups?batch=W24&size=1-10&sort=name&order=desc&page=1&per_page=2&utm=x',
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({
      data: [
        { startup: scenarioStartups()[2], status: null },
        { startup: scenarioStartups()[3], status: null },
      ],
      pagination: { page: 1, per_page: 2, total: 4, total_pages: 2 },
      batch_total: 4,
      tracked: 1,
    })
    expect(Object.keys(body as object)).toEqual(['data', 'pagination', 'batch_total', 'tracked'])
    expect(Object.keys((body as { data: { startup: object }[] }).data[0].startup)).toEqual([
      'slug',
      'name',
      'website',
      'batch',
      'team_size',
      'industries',
      'one_liner',
      'tags',
      'description',
    ])
  })

  it('rejects malformed query strings like the axum extractor (as JSON)', async () => {
    const h = harness()
    const cases: [string, RegExp][] = [
      ['', /^Failed to deserialize query string: batch: missing field `batch`$/],
      ['?batch=W24&page=abc', /^Failed to deserialize query string: page: /],
      ['?batch=W24&page=', /^Failed to deserialize query string: page: /],
      ['?batch=W24&per_page=-1', /^Failed to deserialize query string: per_page: /],
      ['?batch=W24&hide_contacted=1', /^Failed to deserialize query string: hide_contacted: /],
      ['?batch=W24&page=1&page=2', /^Failed to deserialize query string: duplicate field `page`$/],
    ]
    for (const [query, error] of cases) {
      await expectError(await get(h, `/api/startups${query}`), 400, error)
    }
  })

  it('validates sort, then size, then order, then the batch, in Rust order', async () => {
    const h = harness()
    const cases: [string, string][] = [
      [
        '?batch=&sort=bad&size=10-1&order=x',
        'invalid input: sort must be `name` or `team_size`, got `bad`',
      ],
      [
        '?batch=&size=%2010-1%20&order=x',
        'invalid input: team size must look like `1-10`, got `10-1`',
      ],
      [
        '?batch=&size=5&order=%20Sideways%20',
        'invalid input: order must be `asc` or `desc`, got `sideways`',
      ],
      ['?batch=%20%20', 'invalid input: batch must not be empty'],
      [
        '?batch=Q24',
        'invalid input: unrecognized batch `Q24`; use codes like W24, S24, F24, X25 or names like winter-2024',
      ],
    ]
    for (const [query, error] of cases) {
      await expectError(await get(h, `/api/startups${query}`), 400, error)
    }
    expect((await get(h, '/api/startups?batch=W24&order=DESC')).status).toBe(200)
  })

  it('clamps paging like Rust: page 0 is 1, per_page is kept within 1..100', async () => {
    const h = harness()
    const pagination = async (query: string) =>
      ((await (await get(h, `/api/startups?batch=W24${query}`)).json()) as { pagination: object })
        .pagination
    expect(await pagination('&page=0&per_page=1000')).toEqual({
      page: 1,
      per_page: 100,
      total: 4,
      total_pages: 1,
    })
    expect(await pagination('&per_page=0&page=9')).toEqual({
      page: 9,
      per_page: 1,
      total: 4,
      total_pages: 4,
    })
  })

  it('answers 502 when the batch does not exist upstream or cannot be reached', async () => {
    const url = 'https://yc-oss.github.io/api/batches/winter-2099.json'
    await expectError(
      await get(harness({ routes: { [url]: { status: 404 } } }), '/api/startups?batch=W99'),
      502,
      'startup directory error: batch `W99` not found',
    )
    await expectError(
      await get(
        harness({ routes: { [url]: { error: 'dns failure' } } }),
        '/api/startups?batch=w99',
      ),
      502,
      `startup directory error: cannot reach ${url}: dns failure`,
    )
    await expectError(
      await get(harness({ routes: { [url]: { body: '{}' } } }), '/api/startups?batch=w99'),
      502,
      /^startup directory error: unexpected YC directory payload: /,
    )
  })

  it('answers 400 for more than 20 industry keywords', async () => {
    const industry = encodeURIComponent(Array.from({ length: 21 }, (_, i) => `k${i}`).join(' '))
    await expectError(
      await get(harness(), `/api/startups?batch=W24&industry=${industry}`),
      400,
      'invalid input: too many industry keywords',
    )
  })
})

describe('POST /api/startups/inspect', () => {
  it('rejects bodies like the axum Json extractor (as JSON)', async () => {
    const h = harness()
    await expectError(
      await raw(h, '/api/startups/inspect', '{}', 'text/plain'),
      415,
      'Expected request with `Content-Type: application/json`',
    )
    await expectError(
      await raw(h, '/api/startups/inspect', '{"startup":'),
      400,
      /^Failed to parse the request body as JSON: /,
    )
    const { industries: _missing, ...partial } = BETA
    void _missing
    await expectError(
      await send(h, '/api/startups/inspect', { startup: partial }),
      422,
      'Failed to deserialize the JSON body into the target type: startup.industries: missing field `industries`',
    )
    await expectError(
      await send(h, '/api/startups/inspect', { startup: { ...BETA, team_size: -1 } }),
      422,
      /^Failed to deserialize the JSON body into the target type: startup.team_size: /,
    )
    await expectError(
      await raw(h, '/api/startups/inspect', `{"x":"${'a'.repeat(2 * 1024 * 1024)}"}`),
      413,
      'Failed to buffer the request body: length limit exceeded',
    )
  })

  it('drafts the email from founders and the website and writes nothing', async () => {
    await setupProfile(db)
    const alpha = rustStartup('alpha', 'https://alpha.com')
    const h = harness({
      routes: startupRoutes(alpha, { founders: [GRACE], html: '<p>grace@alpha.com</p>' }),
    })
    const { tags: _tags, description: _description, ...minimal } = alpha
    void _tags
    void _description
    const response = await send(h, '/api/startups/inspect', { startup: minimal, extra: true })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toEqual({
      startup: { ...alpha, tags: [] },
      highlights: [],
      founders: [GRACE],
      contact: { email: 'grace@alpha.com', founder: GRACE, origin: 'scraped' },
      email: {
        to: 'grace@alpha.com',
        subject: 'alpha Inc x Ada',
        body: 'Hi Grace, loved alpha Inc in Fintech.',
      },
      status: null,
    })
    expect(Object.keys(body as object)).toEqual([
      'startup',
      'highlights',
      'founders',
      'contact',
      'email',
      'status',
    ])
    expect(await countRows(db, 'applications')).toBe(0)
  })

  it('maps an unexpected storage failure to the Rust repository error (500)', async () => {
    await db.prepare('DELETE FROM outreach_profile').run()
    await expectError(
      await send(harness(), '/api/startups/inspect', { startup: rustStartup('gamma', null) }),
      500,
      'repository error: outreach_profile row 1 is missing',
    )
  })

  it('swallows founder and contact failures and never guesses for an unreachable site', async () => {
    await setupProfile(db)
    await seedApplication(db, 'beta', 'FAILED_NO_CONTACT')
    const routes = startupRoutes(BETA, { html: null })
    routes['https://www.ycombinator.com/companies/beta'] = { status: 403 }
    const response = await send(harness({ routes }), '/api/startups/inspect', { startup: BETA })
    expect(await response.json()).toMatchObject({
      founders: [],
      contact: null,
      email: { to: '', subject: 'beta Inc x Ada', body: 'Hi there, loved beta Inc in Fintech.' },
      status: 'FAILED_NO_CONTACT',
    })
  })
})

describe('POST /api/startups/send', () => {
  function sendHarness(pipeline: FakePipeline = fakePipeline(), envOverrides = {}) {
    return harness({ pipeline, env: envOverrides })
  }

  it('checks ensure_can_send first: mailer, resume, then the outreach sender (D9)', async () => {
    await setupProfile(db, { resume: false, sender: '' })
    await expectError(
      await send(
        sendHarness(undefined, { MAILER: 'resend', RESEND_API_KEY: '' }),
        '/api/startups/send',
        {
          startup: BETA,
          email: EMAIL,
        },
      ),
      400,
      'Resend is not configured; check the [email] section and API token',
    )
    await expectError(
      await send(sendHarness(), '/api/startups/send', { startup: BETA, email: EMAIL }),
      400,
      'resume file not found; fix [applicant].resume_path',
    )
    await setupProfile(db, { sender: '' })
    await expectError(
      await send(sendHarness(), '/api/startups/send', { startup: BETA, email: EMAIL }),
      400,
      'outreach sender is not set; choose one in Settings > Profile',
    )
  })

  it('validates the reviewed email in Rust order', async () => {
    await setupProfile(db, { dailyLimit: 1 })
    const h = sendHarness(fakePipeline({ suppressed: ['ceo@beta.com'] }))
    const post = (email: object, startup: Startup = BETA) =>
      send(h, '/api/startups/send', { startup, email })
    await expectError(
      await post({ ...EMAIL, to: 'not an@email.com' }),
      400,
      'invalid input: `not an@email.com` is not a valid recipient address',
    )
    await expectError(
      await post({ ...EMAIL, subject: '  ' }),
      400,
      'invalid input: subject and body must not be empty',
    )
    await expectError(
      await post({ ...EMAIL, body: '\n' }),
      400,
      'invalid input: subject and body must not be empty',
    )
    await expectError(
      await post({ ...EMAIL, subject: 's'.repeat(999) }),
      400,
      'invalid input: subject must be at most 998 characters',
    )
    await seedApplication(db, 'beta', 'APPLIED')
    await expectError(await post(EMAIL), 400, 'invalid input: beta Inc was already applied to')
    await expectError(
      await post(EMAIL, rustStartup('gamma', null)),
      400,
      'invalid input: ceo@beta.com is on the suppression list',
    )
    await seedApplication(db, 'delta', 'APPLIED', { appliedAt: '2026-10-25 08:30:00' })
    await expectError(
      await post({ ...EMAIL, to: 'hello@epsilon.com' }, rustStartup('epsilon', null)),
      400,
      'invalid input: daily send limit reached, try again tomorrow',
    )
  })

  it('maps the pipeline results: the cap (D5), in progress (D7), sent, failed and unknown (D8)', async () => {
    await setupProfile(db)
    const pipeline = fakePipeline({
      create: [
        { ok: false, reason: 'cap_reached' },
        { ok: false, reason: 'outreach_limit_reached' },
        { ok: false, reason: 'in_progress' },
      ],
      dispatch: [
        { state: 'sent' },
        {
          state: 'failed',
          detail: 'Resend responded 422 Unprocessable Entity: {"name":"validation_error"}',
        },
        {
          state: 'queued',
          messageId: '',
          reason: 'unknown_outcome',
          nextAttemptAt: LEADS_NOW + 60_000,
          detail: 'Resend did not answer within 15 s',
        },
      ],
    })
    const h = sendHarness(pipeline)
    const post = () => send(h, '/api/startups/send', { startup: BETA, email: EMAIL })
    const limit = 'invalid input: daily send limit reached, try again tomorrow'
    await expectError(await post(), 400, limit)
    await expectError(await post(), 400, limit)
    await expectError(
      await post(),
      400,
      'invalid input: a send to beta Inc is already in progress; check Mail > Sent before retrying',
    )

    const sent = await post()
    expect(sent.status).toBe(200)
    expect(await sent.text()).toBe('{"outcome":{"kind":"applied"}}')
    const failed = await post()
    expect(await failed.text()).toBe(
      JSON.stringify({
        outcome: {
          kind: 'send_failed',
          detail:
            'mailer error: Resend responded 422 Unprocessable Entity: {"name":"validation_error"}',
        },
      }),
    )
    const unknown = await post()
    expect(await unknown.json()).toEqual({
      outcome: {
        kind: 'send_failed',
        detail:
          'mailer error: Resend did not confirm the send (Resend did not answer within 15 s); it may still be delivered, check Mail > Sent before retrying',
      },
    })

    const input = pipeline.calls.create[3].input
    expect(input).toMatchObject({
      kind: 'outreach',
      ycSlug: 'beta',
      companyName: 'beta Inc',
      website: 'https://beta.com',
      fromAddress: 'riandradiva@weaveward.com',
      fromName: 'Riandra Diva',
      to: 'ceo@beta.com',
      replyTo: 'ada@example.dev',
      subject: 'Custom subject',
      body: 'Custom body',
      resumeAttachmentId: 'att_resume',
      huntRunId: null,
    })
    expect(await countRows(db, 'applications')).toBe(0)
  })
})

describe('POST /api/startups/skip', () => {
  it('records SKIPPED without a contact and audits it', async () => {
    await seedApplication(db, 'beta', 'FAILED_NO_CONTACT', { contact: 'x@beta.com' })
    const response = await send(harness(), '/api/startups/skip', { startup: BETA })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('{"status":"SKIPPED"}')
    const row = await db
      .prepare(
        'SELECT status, contact_email, company_name, website FROM applications WHERE yc_slug = ?1',
      )
      .bind('beta')
      .first()
    expect(row).toEqual({
      status: 'SKIPPED',
      contact_email: null,
      company_name: 'beta Inc',
      website: 'https://beta.com',
    })
    const audit = await db
      .prepare("SELECT action, summary FROM audit_log WHERE action = 'outreach.skipped'")
      .first()
    expect(audit).toEqual({ action: 'outreach.skipped', summary: 'Riandra Diva skipped beta Inc' })
  })

  it('refuses to overwrite an APPLIED row (D4), in the same batch as the write', async () => {
    await seedApplication(db, 'beta', 'APPLIED', {
      contact: 'ceo@beta.com',
      appliedAt: '2026-10-25 08:00:00',
    })
    await expectError(
      await send(harness(), '/api/startups/skip', { startup: BETA }),
      400,
      'invalid input: beta Inc was already applied to',
    )
    const row = await db
      .prepare('SELECT status, contact_email, applied_at FROM applications WHERE yc_slug = ?1')
      .bind('beta')
      .first()
    expect(row).toEqual({
      status: 'APPLIED',
      contact_email: 'ceo@beta.com',
      applied_at: '2026-10-25 08:00:00',
    })
    expect(await countRows(db, 'audit_log')).toBe(0)
  })

  it('records SKIPPED for a startup that has no row yet', async () => {
    const response = await send(harness(), '/api/startups/skip', {
      startup: rustStartup('gamma', null),
    })
    expect(await response.text()).toBe('{"status":"SKIPPED"}')
    const row = await db
      .prepare('SELECT status, website FROM applications WHERE yc_slug = ?1')
      .bind('gamma')
      .first()
    expect(row).toEqual({ status: 'SKIPPED', website: null })
    expect(await countRows(db, 'audit_log')).toBe(1)
  })
})

describe('GET /api/applications and the summary', () => {
  beforeEach(async () => {
    await seedApplication(db, 'acme', 'APPLIED', {
      name: 'Acme',
      contact: 'jane@acme.ai',
      appliedAt: '2026-10-23 09:14:02',
    })
    await seedApplication(db, 'beacon', 'SKIPPED', {
      name: 'Beacon',
      appliedAt: '2026-10-23 09:11:40',
    })
    await seedApplication(db, 'coin', 'FAILED_NO_CONTACT', {
      name: 'coin',
      appliedAt: '2026-10-24 00:00:00',
    })
  })

  it('pages applications with Rust defaults and exact keys', async () => {
    const response = await get(harness(), '/api/applications?per_page=1000&page=0&q=')
    const body = (await response.json()) as { data: object[]; pagination: object }
    expect(body.pagination).toEqual({ page: 1, per_page: 100, total: 3, total_pages: 1 })
    expect(body.data.map((row) => (row as { yc_slug: string }).yc_slug)).toEqual([
      'coin',
      'acme',
      'beacon',
    ])
    expect(body.data[1]).toEqual({
      id: expect.any(Number),
      yc_slug: 'acme',
      company_name: 'Acme',
      website: null,
      contact_email: 'jane@acme.ai',
      status: 'APPLIED',
      applied_at: '2026-10-23 09:14:02',
    })
  })

  it('filters by status case-insensitively and sorts by a whitelisted column', async () => {
    const h = harness()
    const applied = await get(h, '/api/applications?status=%20applied%20')
    expect(((await applied.json()) as { pagination: { total: number } }).pagination.total).toBe(1)
    const byName = await get(h, '/api/applications?sort=company_name&order=asc')
    expect(
      ((await byName.json()) as { data: { yc_slug: string }[] }).data.map((row) => row.yc_slug),
    ).toEqual(['acme', 'beacon', 'coin'])
  })

  it('rejects bad parameters with the Rust texts, status first', async () => {
    const h = harness()
    await expectError(
      await get(h, '/api/applications?status=bogus&sort=bad'),
      400,
      'invalid input: unknown application status `bogus`',
    )
    await expectError(
      await get(h, '/api/applications?sort=%20bad%20&order=x'),
      400,
      'invalid input: sort must be `applied_at`, `company_name` or `status`, got `bad`',
    )
    await expectError(
      await get(h, '/api/applications?order=up'),
      400,
      'invalid input: order must be `asc` or `desc`, got `up`',
    )
    await expectError(
      await get(h, '/api/applications?per_page=x'),
      400,
      /^Failed to deserialize query string: per_page: /,
    )
  })

  it('summarizes every row', async () => {
    const response = await get(harness(), '/api/applications/summary')
    expect(await response.text()).toBe('{"total":3,"applied":1,"skipped":1,"failed_no_contact":1}')
  })

  it('answers HEAD on GET routes without a body', async () => {
    const h = harness()
    const response = await h.worker.fetch(
      toRequest('/api/applications/summary', { method: 'HEAD', headers: { cookie } }),
      undefined,
      h.env,
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('')
  })
})

describe('DELETE /api/applications', () => {
  beforeEach(async () => {
    await seedApplication(db, 'acme', 'APPLIED')
    await seedApplication(db, 'beacon', 'SKIPPED')
  })

  it('removes one slug, nothing for an unknown slug, and everything for a blank slug', async () => {
    const h = harness()
    expect(await (await send(h, '/api/applications?slug=acme', undefined, 'DELETE')).text()).toBe(
      '{"removed":1}',
    )
    expect(await (await send(h, '/api/applications?slug=nope', undefined, 'DELETE')).text()).toBe(
      '{"removed":0}',
    )
    expect(await (await send(h, '/api/applications?slug=%20', undefined, 'DELETE')).text()).toBe(
      '{"removed":1}',
    )
    const audits = await db
      .prepare(
        "SELECT subject_id, summary, detail_json FROM audit_log WHERE action = 'outreach.reset' ORDER BY id",
      )
      .all()
    expect(audits.results).toEqual([
      {
        subject_id: 'acme',
        summary: 'Riandra Diva reset acme: 1 removed',
        detail_json: '{"removed":1,"slug":"acme"}',
      },
      {
        subject_id: null,
        summary: 'Riandra Diva reset the tracker: 1 removed',
        detail_json: '{"removed":1,"slug":null}',
      },
    ])
  })

  it('refuses while a hunt is running, in the same statement as the delete', async () => {
    await db
      .prepare(
        `INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, created_at, updated_at)
         VALUES ('hnt_1', 'preparing', 1, '{}', 1, 1, 1)`,
      )
      .run()
    await expectError(
      await send(harness(), '/api/applications', undefined, 'DELETE'),
      409,
      'a hunt is running, try again when it finishes',
    )
    expect(await countRows(db, 'applications')).toBe(2)
    expect(await countRows(db, 'audit_log')).toBe(0)
  })
})

describe('hunt endpoints (legacy shapes)', () => {
  it('returns the default HuntRun with no ETag before any hunt', async () => {
    const response = await get(harness(), '/api/hunt')
    expect(response.status).toBe(200)
    expect(response.headers.get('ETag')).toBeNull()
    expect(await response.text()).toBe(
      '{"running":false,"criteria":null,"discovered":null,"events":[],"report":null,"error":null}',
    )
  })

  it('validates POST /api/hunt in Rust order and starts a single run', async () => {
    const h = harness({
      env: { MAILER: 'resend', RESEND_API_KEY: '' },
      routes: { 'https://yc-oss.github.io/api/batches/winter-2099.json': { status: 404 } },
    })
    await expectError(
      await send(h, '/api/hunt', { batch: 'W24' }),
      422,
      'Failed to deserialize the JSON body into the target type: dry_run: missing field `dry_run`',
    )
    await expectError(
      await send(h, '/api/hunt', { batch: 'W24', dry_run: true, limit: -1 }),
      422,
      /^Failed to deserialize the JSON body into the target type: limit: /,
    )
    await expectError(
      await send(h, '/api/hunt', { batch: 'W24', size: 'big', dry_run: false }),
      400,
      'invalid input: team size must look like `1-10`, got `big`',
    )
    await expectError(
      await send(h, '/api/hunt', { batch: 'W24', dry_run: false }),
      400,
      'Resend is not configured; check the [email] section and API token',
    )
    const started = await send(h, '/api/hunt', { batch: 'w99', dry_run: true, industry: '  ' })
    expect(started.status).toBe(202)
    expect(await started.text()).toBe('{"started":true,"poll":"/hunt"}')
  })

  it('returns 404 JSON for unknown lead paths and 405 with Allow for known ones', async () => {
    const h = harness()
    const unknown = await get(h, '/api/startups/unknown')
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toEqual({ error: 'not found', code: 'not_found' })
    const wrong = await send(h, '/api/hunt', {}, 'PUT')
    expect(wrong.status).toBe(405)
    expect(wrong.headers.get('Allow')).toBe('GET, POST, HEAD')
    const trailing = await get(h, '/api/applications/')
    expect(trailing.status).toBe(404)
  })
})

describe('unexpected storage failures on legacy routes', () => {
  it('answer the Rust repository error (500) on every endpoint that reads or writes D1', async () => {
    await setupProfile(db)
    await storeBatch(db, 'winter-2024', scenarioStartups(), LEADS_NOW)
    const h = harness()
    const message = 'D1_ERROR: database is locked'
    const cases: [RegExp, string, string, unknown?][] = [
      [/yc_batches|directory_syncs/, 'GET', '/api/batches'],
      [/applications/, 'GET', '/api/startups?batch=W24'],
      [/applications/, 'POST', '/api/startups/send', { startup: BETA, email: EMAIL }],
      [/applications/, 'POST', '/api/startups/skip', { startup: BETA }],
      [/applications/, 'GET', '/api/applications'],
      [/applications/, 'GET', '/api/applications/summary'],
      [/applications/, 'DELETE', '/api/applications?slug=beta'],
      [/hunt_runs/, 'GET', '/api/hunt'],
      [/hunt_runs/, 'POST', '/api/hunt', { batch: 'W24', dry_run: true }],
    ]
    for (const [pattern, method, path, body] of cases) {
      const broken = { ...h.env, DB: failingDb(db, pattern, message) }
      const request =
        method === 'GET'
          ? getRequest(path, { cookie })
          : jsonRequest(path, { method, body: body ?? {}, cookie })
      const response = await h.worker.fetch(request, undefined, broken)
      await expectError(response, 500, `repository error: ${message}`)
    }
  })
})

describe('GET /api/settings legacy fields come from LeadsInfo', () => {
  it('reports the sender, resume, hunt state and the outreach limit', async () => {
    await setupProfile(db, { dailyLimit: 12 })
    const h = harness()
    await db
      .prepare(
        `INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, created_at, updated_at)
         VALUES ('hnt_1', 'preparing', 1, '{}', 1, 1, 1)`,
      )
      .run()
    const body = (await (await get(h, '/api/settings')).json()) as Record<string, unknown>
    expect(body).toMatchObject({
      mailer_provider: 'Log',
      mailer_configured: true,
      sender: 'Riandra Diva <riandradiva@weaveward.com>',
      resume_loaded: true,
      hunt_running: true,
    })
    expect((body.quota as { outreach_daily_limit: number }).outreach_daily_limit).toBe(12)
  })
})
