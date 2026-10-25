import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Env } from '../../src/env'
import { RESEND_EMAILS_URL } from '../../src/mail/resend'
import { insertSession, seedUser } from '../support/auth'
import { fixedClock } from '../support/clock'
import { countingDb } from '../support/counting-db'
import { resetDb } from '../support/db'
import { sequentialIds } from '../support/ids'
import { jsonRequest } from '../support/requests'
import { makeWorker, type TestWorker } from '../support/worker'
import { insertAttachment, insertMessage, linkAttachment } from './helpers'

const db = env.DB
// A minute that is not a cleanup minute (minute % 15 != 7).
const TICK_AT = Date.UTC(2026, 9, 25, 9, 1)
const BATCH_URL = 'https://yc-oss.github.io/api/batches/winter-2024.json'
const TICK_LIMIT = 40

// A yc-oss batch (the public API's shape) of three small, active startups that publish an address.
const COMPANIES = ['alpha', 'beta', 'gamma'].map((slug, index) => ({
  id: index + 1,
  name: `${slug[0].toUpperCase()}${slug.slice(1)}`,
  slug,
  website: `https://${slug}.com`,
  team_size: 3,
  industries: ['Fintech'],
  tags: ['Payments'],
  batch: 'Winter 2024',
  status: 'Active',
  one_liner: 'Payments for robots',
}))
const WEBSITE_HOSTS = new Set(COMPANIES.map((company) => new URL(company.website).hostname))

type Scenario = { fetch: typeof fetch; calls: string[]; unexpected: string[] }

// Resend accepts every send, YC pages have no founders and each website's home page shows a contact
// address. Any other URL fails the test: nothing reaches the network.
function scenarioFetch(): Scenario {
  const calls: string[] = []
  const unexpected: string[] = []
  let accepted = 0
  const fetcher = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    calls.push(request.url)
    const url = new URL(request.url)
    if (request.url === RESEND_EMAILS_URL) {
      accepted += 1
      return Response.json({ id: `re_${accepted}` })
    }
    if (request.url === BATCH_URL) return Response.json(COMPANIES)
    if (url.hostname === 'www.ycombinator.com') return new Response('not found', { status: 404 })
    if (WEBSITE_HOSTS.has(url.hostname)) {
      if (url.pathname !== '/') return new Response('not found', { status: 404 })
      return new Response(`<a href="mailto:hello@${url.hostname}">Say hello</a>`, {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      })
    }
    unexpected.push(request.url)
    throw new TypeError(`unexpected request to ${request.url}`)
  }
  return { fetch: fetcher as typeof fetch, calls, unexpected }
}

type CountingKv = { kv: KVNamespace; count(): number }

// Counts every KV operation, the other half of the tick's storage budget next to D1 queries.
function countingKv(inner: KVNamespace): CountingKv {
  let operations = 0
  const counted = (name: 'get' | 'getWithMetadata' | 'put' | 'delete' | 'list') => {
    const method = (inner[name] as (...args: unknown[]) => unknown).bind(inner)
    return (...args: unknown[]) => {
      operations += 1
      return method(...args)
    }
  }
  const kv = {
    get: counted('get'),
    getWithMetadata: counted('getWithMetadata'),
    put: counted('put'),
    delete: counted('delete'),
    list: counted('list'),
  }
  return { kv: kv as unknown as KVNamespace, count: () => operations }
}

async function seedProfile(): Promise<void> {
  await db
    .prepare(
      `INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at)
       VALUES ('att_resume', 'att/att_resume', 'resume', 'base64', 'resume.pdf', 'application/pdf', 4, ?1)`,
    )
    .bind(TICK_AT)
    .run()
  await env.FILES.put('att/att_resume', 'JVBERg==')
  await db
    .prepare(
      `UPDATE outreach_profile
       SET applicant_name = 'Ada', applicant_email = 'ada@example.dev',
           template_subject = '{{company_name}} x {{applicant_name}}',
           template_body = 'Hi {{founder_first_name}}, I loved {{company_name}}.', daily_limit = 10,
           sender_address = 'riandradiva@weaveward.com', sender_name = 'Riandra Diva',
           resume_attachment_id = 'att_resume'
       WHERE id = 1`,
    )
    .run()
}

async function startHunt(worker: TestWorker, workerEnv: Env, dryRun: boolean): Promise<void> {
  const user = await seedUser(db, { email: 'riandradiva@weaveward.com', now: TICK_AT })
  const { cookie } = await insertSession(db, user.id, { now: TICK_AT })
  const body = { batch: 'W24', size: '1-10', limit: null, dry_run: dryRun }
  const response = await worker.fetch(
    jsonRequest('/api/hunt', { body, cookie }),
    undefined,
    workerEnv,
  )
  expect(response.status).toBe(202)
  const run = await db
    .prepare('SELECT status, discovered FROM hunt_runs')
    .first<{ status: string; discovered: number }>()
  expect(run).toEqual({ status: 'running', discovered: 3 })
}

async function seedDueMail(count: number): Promise<void> {
  await insertAttachment(db, env.FILES, { id: 'att_shared', content: 'JVBERg==' })
  for (let i = 1; i <= count; i++) {
    const id = `msg_${String(i).padStart(2, '0')}`
    await insertMessage(db, { id, nextAttemptAt: TICK_AT - 1000 })
    await linkAttachment(db, id, 'att_shared')
  }
}

async function tickSummary() {
  const row = await db
    .prepare('SELECT last_tick_summary_json FROM scheduler_state WHERE id = 1')
    .first<{ last_tick_summary_json: string }>()
  return JSON.parse(row?.last_tick_summary_json ?? '{}') as {
    steps: Record<string, Record<string, number>>
    errors: unknown[]
  }
}

async function count(sql: string): Promise<number> {
  return (await db.prepare(sql).first<{ n: number }>())?.n ?? 0
}

// 12.6 tick-budget: the real tick (sweep, campaigns, dispatch, then A's hunt step) with 20 due
// messages and a running hunt stays within 40 external fetches and 40 D1 queries plus KV operations.
describe('tick budget with 20 due messages and a running hunt (12.6)', () => {
  let scenario: Scenario
  let worker: TestWorker
  let workerEnv: Env

  beforeEach(async () => {
    await resetDb(db)
    await seedProfile()
    scenario = scenarioFetch()
    worker = makeWorker({
      clock: fixedClock(TICK_AT),
      fetch: scenario.fetch,
      ids: sequentialIds(),
      random: () => 0,
    })
    workerEnv = { ...env, MAILER: 'resend', RESEND_API_KEY: 're_test_placeholder' }
  })

  async function measuredTick() {
    const before = scenario.calls.length
    const d1 = countingDb(db)
    const kv = countingKv(env.FILES)
    await worker.scheduled(TICK_AT, { ...workerEnv, DB: d1.db, FILES: kv.kv })
    const fetched = scenario.calls.slice(before)
    return { fetched, storage: d1.count() + kv.count(), summary: await tickSummary() }
  }

  it('lets mail take the sends first while a live hunt waits, within the limits', async () => {
    await startHunt(worker, workerEnv, false)
    await seedDueMail(20)

    const { fetched, storage, summary } = await measuredTick()

    expect(scenario.unexpected).toEqual([])
    expect(fetched.length).toBeLessThanOrEqual(TICK_LIMIT)
    expect(storage).toBeLessThanOrEqual(TICK_LIMIT)
    expect(summary.errors).toEqual([])
    expect(summary.steps.dispatch).toMatchObject({ claimed: 5, sent: 5 })
    expect(summary.steps.hunt).toMatchObject({ claimed: 1, errors: 0 })
    // SEND_PER_TICK is shared: the five sends went to the due mail, so the hunt sent nothing.
    expect(fetched.filter((url) => url === RESEND_EMAILS_URL)).toHaveLength(5)
    expect(await count("SELECT COUNT(*) AS n FROM messages WHERE kind = 'hunt'")).toBe(0)
    expect(await count("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent'")).toBe(5)
  })

  it('scrapes a dry-run startup in the same tick as five sends, within the limits', async () => {
    await startHunt(worker, workerEnv, true)
    await seedDueMail(20)

    const { fetched, storage, summary } = await measuredTick()

    expect(scenario.unexpected).toEqual([])
    expect(fetched.length).toBeLessThanOrEqual(TICK_LIMIT)
    expect(storage).toBeLessThanOrEqual(TICK_LIMIT)
    expect(summary.errors).toEqual([])
    expect(summary.steps.dispatch).toMatchObject({ claimed: 5, sent: 5 })
    expect(summary.steps.hunt).toMatchObject({ claimed: 1, errors: 0 })
    expect(summary.steps.hunt.committed).toBeGreaterThanOrEqual(1)
    expect(fetched.filter((url) => url === RESEND_EMAILS_URL)).toHaveLength(5)
    expect(fetched.some((url) => WEBSITE_HOSTS.has(new URL(url).hostname))).toBe(true)
    expect(await count('SELECT previewed AS n FROM hunt_runs')).toBeGreaterThanOrEqual(1)
  })
})
