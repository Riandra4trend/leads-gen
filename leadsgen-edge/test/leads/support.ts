import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import type { SendHookContext, SendOutcome } from '../../src/contracts/mail'
import type { TickStep, TickSummary } from '../../src/contracts/scheduler'
import { createDeps, type DepsOverrides } from '../../src/deps'
import type { Env } from '../../src/env'
import { huntTickStep } from '../../src/leads/hunt-step'
import { runTick } from '../../src/scheduler/tick'
import { searchText, type DirectoryRow } from '../../src/leads/directory-parse'
import { storeCompaniesStatements } from '../../src/leads/directory-store'
import { HUNT_REMAINING_SQL } from '../../src/leads/hunt-repo'
import type { ProfileSnapshot } from '../../src/leads/ports'
import { leadsSendHooks } from '../../src/leads/send-hooks'
import type { Founder, Startup } from '../../src/leads/types'
import { utcDay } from '../../src/lib/time'
import { insertSession, seedUser, type SeededUser } from '../support/auth'
import { fixedClock, type FixedClock } from '../support/clock'
import { fakeFetch, type FakeFetch, type FakeRouteSpec } from '../support/fake-fetch'
import { fakeMailInfo } from '../support/fake-mail-info'
import { fakePipeline, type FakePipeline, type FakePipelineScript } from '../support/fake-pipeline'
import { sequentialIds } from '../support/ids'
import { seededRandom } from '../support/random'
import { makeWorker, testEnv, type TestWorker } from '../support/worker'
import statementsSql from '../foundation/statements.sql?raw'

function parseStatements(text: string): Record<string, string> {
  const statements: Record<string, string> = {}
  for (const chunk of text.split(/^-- stmt: /m)) {
    const trimmed = chunk.trim()
    if (trimmed === '') continue
    const newline = trimmed.indexOf('\n')
    statements[trimmed.slice(0, newline).trim()] = trimmed
      .slice(newline + 1)
      .trim()
      .replace(/;$/, '')
  }
  return statements
}

export const STATEMENTS = parseStatements(statementsSql)

export function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim().replace(/;$/, '')
}

// The Rust test helper `startup(slug, website)`.
export function rustStartup(slug: string, website: string | null): Startup {
  return {
    slug,
    name: `${slug} Inc`,
    website,
    batch: 'Winter 2024',
    team_size: 3,
    industries: ['Fintech'],
    one_liner: 'Payments for robots',
    tags: ['Payments'],
    description: '',
  }
}

export const GRACE: Founder = { full_name: 'Grace Hopper', title: 'CEO' }

// The Rust `scenario()`: alpha (founder Grace), beta (no contact), gamma (no website), delta.
export function scenarioStartups(): Startup[] {
  return [
    rustStartup('alpha', 'https://alpha.com'),
    rustStartup('beta', 'https://beta.com'),
    rustStartup('gamma', null),
    rustStartup('delta', 'https://delta.com'),
  ]
}

export const SCENARIO_FOUNDERS: Record<string, Founder[]> = { alpha: [GRACE] }
export const SCENARIO_CONTACTS: Record<string, string> = {
  alpha: 'grace@alpha.com',
  delta: 'hello@delta.com',
}

export const RUST_TEMPLATE = {
  subject: '{{company_name}} x {{applicant_name}}',
  body: 'Hi {{founder_first_name}}, loved {{company_name}} in {{ industry }}.',
}

// The Rust test helper `profile(with_resume, daily_limit)` as an edge snapshot.
export function rustProfile(withResume: boolean, dailyLimit: number): ProfileSnapshot {
  return {
    applicant: {
      name: 'Ada',
      email: 'ada@example.dev',
      portfolio: 'https://ada.dev',
      highlights: [],
      max_highlights: 3,
    },
    template: { ...RUST_TEMPLATE },
    dailyLimit,
    senderAddress: 'riandradiva@weaveward.com',
    senderName: 'Riandra Diva',
    resume: withResume
      ? {
          attachmentId: 'att_resume',
          filename: 'resume.pdf',
          contentType: 'application/pdf',
          sizeBytes: 4,
          uploadedAt: 0,
        }
      : null,
    version: 1,
  }
}

export function directoryRowOf(startup: Startup): DirectoryRow {
  return {
    startup,
    teamSize: startup.team_size ?? 1,
    nameLower: startup.name.toLowerCase(),
    industryHaystack: [...startup.industries, ...startup.tags]
      .map((value) => value.toLowerCase())
      .join(' | '),
    searchText: searchText(startup),
  }
}

// Puts a batch into the D1 directory cache as freshly synced, so nothing is fetched.
export async function storeBatch(
  db: D1Database,
  slug: string,
  startups: readonly Startup[],
  now: number,
): Promise<void> {
  await db.batch(storeCompaniesStatements(db, slug, startups.map(directoryRowOf), now))
}

export async function seedApplication(
  db: D1Database,
  slug: string,
  status: 'APPLIED' | 'SKIPPED' | 'FAILED_NO_CONTACT',
  options: { appliedAt?: string; name?: string; contact?: string | null } = {},
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO applications (yc_slug, company_name, website, contact_email, status, applied_at)
       VALUES (?1, ?2, NULL, ?3, ?4, ?5)`,
    )
    .bind(
      slug,
      options.name ?? slug,
      options.contact ?? null,
      status,
      options.appliedAt ?? '2026-01-01 00:00:00',
    )
    .run()
}

export type ProfileSetup = {
  dailyLimit?: number
  resume?: boolean
  sender?: string
  senderName?: string | null
  template?: { subject: string; body: string }
  applicantName?: string
  applicantEmail?: string
  createdBy?: string | null
}

// Writes the singleton profile (and a resume attachment row plus its KV text when asked).
export async function setupProfile(
  db: D1Database,
  setup: ProfileSetup = {},
  files: KVNamespace = env.FILES,
): Promise<string | null> {
  const template = setup.template ?? RUST_TEMPLATE
  let resumeId: string | null = null
  if (setup.resume ?? true) {
    resumeId = 'att_resume'
    await db
      .prepare(
        `INSERT OR REPLACE INTO attachments (id, kv_key, purpose, encoding, filename, content_type,
           size_bytes, created_by, created_at)
         VALUES (?1, ?2, 'resume', 'base64', 'resume.pdf', 'application/pdf', 4, ?3, 1)`,
      )
      .bind(resumeId, `att/${resumeId}`, setup.createdBy ?? null)
      .run()
    await files.put(`att/${resumeId}`, 'JVBERg==')
  }
  await db
    .prepare(
      `UPDATE outreach_profile
       SET applicant_name = ?1, applicant_email = ?2, portfolio = 'https://ada.dev', template_subject = ?3,
           template_body = ?4, daily_limit = ?5, sender_address = ?6, sender_name = ?7,
           resume_attachment_id = ?8
       WHERE id = 1`,
    )
    .bind(
      setup.applicantName ?? 'Ada',
      setup.applicantEmail ?? 'ada@example.dev',
      template.subject,
      template.body,
      setup.dailyLimit ?? 10,
      setup.sender ?? 'riandradiva@weaveward.com',
      setup.senderName === undefined ? 'Riandra Diva' : setup.senderName,
      resumeId,
    )
    .run()
  return resumeId
}

export type SignedIn = { user: SeededUser; cookie: string }

export async function signIn(
  db: D1Database,
  email = 'riandradiva@weaveward.com',
): Promise<SignedIn> {
  const user = await seedUser(db, { email, name: 'Riandra Diva' })
  const { cookie } = await insertSession(db, user.id)
  return { user, cookie }
}

export function ycPage(founders: Founder[]): string {
  const page = {
    component: 'ycdc_new/pages/Companies/ShowPage',
    props: {
      company: {
        founders: founders.map((founder, index) => ({
          user_id: index + 1,
          is_active: true,
          full_name: founder.full_name,
          title: founder.title,
        })),
      },
    },
  }
  const encoded = JSON.stringify(page).replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return `<!DOCTYPE html><html><body><div id="app" data-page="${encoded}"></div></body></html>`
}

const SUBPAGES = ['/about', '/team', '/contact', '/about-us', '/company']

// Routes for one startup: its YC page and its website (base page plus five sub-pages).
export function startupRoutes(
  startup: Startup,
  options: { founders?: Founder[]; html?: string | null } = {},
): Record<string, FakeRouteSpec> {
  const routes: Record<string, FakeRouteSpec> = {
    [`https://www.ycombinator.com/companies/${startup.slug}`]:
      options.founders === undefined ? { status: 404 } : { body: ycPage(options.founders) },
  }
  if (startup.website !== null) {
    const base = new URL(startup.website)
    routes[base.href] =
      options.html === null || options.html === undefined
        ? { status: 404 }
        : { body: options.html, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    for (const path of SUBPAGES) routes[new URL(path, base).href] = { status: 404 }
  }
  return routes
}

// fakeFetch routes that make the real adapters reproduce the Rust scenario's fixed founders and
// contacts: alpha has Grace and grace@alpha.com, delta publishes hello@delta.com, beta has nothing.
export function scenarioRoutes(): Record<string, FakeRouteSpec> {
  const [alpha, beta, gamma, delta] = scenarioStartups()
  return {
    ...startupRoutes(alpha, {
      founders: [GRACE],
      html: '<p>Write to grace@alpha.com</p>',
    }),
    ...startupRoutes(beta, { html: '<p>We are hiring soon.</p>' }),
    ...startupRoutes(gamma),
    ...startupRoutes(delta, { html: '<a href="mailto:hello@delta.com">Say hello</a>' }),
  }
}

type MessageRow = {
  kind: 'outreach' | 'hunt'
  to_json: string
  from_address: string
  subject: string
  yc_slug: string | null
  context_json: string | null
  created_by: string | null
}

// fakePipeline plus the D1 side of B's pipeline that the lead-gen code depends on: outreach and
// hunt messages exist as real rows (so caps, in-progress guards and messageState behave), and the
// finalize batch runs the leads kind hooks under their guard (so APPLIED is written on `sent`).
export function realisticPipeline(
  db: D1Database,
  clock: FixedClock,
  script: FakePipelineScript = {},
  capDefault = 50,
): FakePipeline {
  const fake = fakePipeline(script)
  const hooks = leadsSendHooks()
  return {
    ...fake,
    createClaimedOutreach: async (input, now) => {
      const scripted = await fake.createClaimedOutreach(input, now)
      if (!scripted.ok) return scripted
      const day = utcDay(now)
      const [inserted] = await db.batch([
        db
          .prepare(STATEMENTS.outreach_create_claimed)
          .bind(
            input.messageId,
            input.kind,
            input.kind === 'hunt' ? 40 : 60,
            input.fromAddress,
            input.fromName,
            input.replyTo,
            JSON.stringify([input.to]),
            input.subject,
            input.body,
            input.ycSlug,
            input.huntRunId,
            JSON.stringify({ company_name: input.companyName, website: input.website }),
            now,
            scripted.leaseToken,
            now + 300_000,
            day,
            input.createdBy,
            capDefault,
          ),
        db
          .prepare(STATEMENTS.outreach_attach_resume)
          .bind(input.messageId, input.resumeAttachmentId),
      ])
      if ((inserted.meta.changes ?? 0) === 1) return scripted
      fake.states.delete(input.messageId)
      const busy = await db
        .prepare(
          `SELECT 1 FROM messages WHERE yc_slug = ?1 AND kind IN ('outreach', 'hunt')
             AND status IN ('scheduled', 'queued', 'sending')`,
        )
        .bind(input.ycSlug)
        .first()
      if (busy !== null) return { ok: false, reason: 'in_progress' }
      const left = await db
        .prepare(HUNT_REMAINING_SQL)
        .bind(day, capDefault)
        .first<{ daily_cap: number; sent_today: number }>()
      const capFull = left !== null && left.daily_cap - left.sent_today < 1
      return { ok: false, reason: capFull ? 'cap_reached' : 'outreach_limit_reached' }
    },
    dispatchClaimed: async (messageId, leaseToken, budget, options) => {
      const outcome: SendOutcome = await fake.dispatchClaimed(
        messageId,
        leaseToken,
        budget,
        options,
      )
      const row = await db
        .prepare(
          'SELECT kind, to_json, from_address, subject, yc_slug, context_json, created_by FROM messages WHERE id = ?1',
        )
        .bind(messageId)
        .first<MessageRow>()
      if (row === null) return outcome
      const now = clock.now()
      if (outcome.state === 'queued') {
        await db
          .prepare(STATEMENTS.finalize_requeue)
          .bind(
            messageId,
            leaseToken,
            outcome.nextAttemptAt,
            0,
            0,
            0,
            'unknown',
            'unknown_outcome',
            outcome.detail,
            now,
          )
          .run()
        return outcome
      }
      if (outcome.state !== 'sent' && outcome.state !== 'failed') return outcome
      const ctx: SendHookContext = {
        messageId,
        kind: row.kind,
        finalStatus: outcome.state,
        now,
        to: JSON.parse(row.to_json) as string[],
        fromAddress: row.from_address,
        subject: row.subject,
        ycSlug: row.yc_slug,
        context:
          row.context_json === null
            ? null
            : (JSON.parse(row.context_json) as SendHookContext['context']),
        campaignId: null,
        campaignRecipientId: null,
        replyToInboundId: null,
        providerId: outcome.state === 'sent' ? outcome.providerId : null,
        failureClass: outcome.state === 'failed' ? outcome.failureClass : null,
        lastError: outcome.state === 'failed' ? outcome.detail : null,
        createdBy:
          row.created_by === null
            ? null
            : { id: row.created_by, email: 'riandradiva@weaveward.com', name: null },
      }
      const finalize =
        outcome.state === 'sent'
          ? db
              .prepare(STATEMENTS.finalize_sent)
              .bind(messageId, leaseToken, outcome.providerId, now)
          : db
              .prepare(STATEMENTS.finalize_failed)
              .bind(
                messageId,
                leaseToken,
                now,
                1,
                1,
                outcome.failureClass,
                'rejected',
                outcome.detail,
              )
      const kindHooks = hooks[row.kind]
      const hookStatements =
        outcome.state === 'sent' ? kindHooks.onSent(ctx, db) : kindHooks.onFailed(ctx, db)
      await db.batch([finalize, ...hookStatements])
      return outcome
    },
    messageState: async (messageId) => {
      const row = await db
        .prepare(
          'SELECT status, failure_class, last_error, provider_id FROM messages WHERE id = ?1',
        )
        .bind(messageId)
        .first<{
          status: 'sending' | 'sent' | 'failed' | 'queued' | 'canceled'
          failure_class: null
          last_error: string | null
          provider_id: string | null
        }>()
      return row === null
        ? null
        : {
            status: row.status,
            failureClass: row.failure_class,
            lastError: row.last_error,
            providerId: row.provider_id,
          }
    },
  }
}

const FAILING = Symbol('failing statement')

// D1 whose statements matching `pattern` reject (alone or inside a batch), so legacy routes can be
// driven into their repository-error path while sessions and everything else keep working.
export function failingDb(db: D1Database, pattern: RegExp, message: string): D1Database {
  const fail = () => Promise.reject(new Error(message))
  const failingStatement = (): D1PreparedStatement => {
    const statement = {
      [FAILING]: true,
      bind: () => statement,
      first: fail,
      all: fail,
      run: fail,
      raw: fail,
    }
    return statement as unknown as D1PreparedStatement
  }
  return new Proxy(db, {
    get(target, key) {
      if (key === 'prepare') {
        return (sql: string) => (pattern.test(sql) ? failingStatement() : target.prepare(sql))
      }
      if (key === 'batch') {
        return (statements: D1PreparedStatement[]) =>
          statements.some((statement) => FAILING in statement) ? fail() : target.batch(statements)
      }
      const value: unknown = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

export const LEADS_NOW = Date.UTC(2026, 9, 25, 9, 0, 0)

// Keeps tests that build deps directly away from the mail engine (workstream B).
export const MAIL_FAKES: DepsOverrides = {
  pipeline: () => fakePipeline(),
  mail: () => fakeMailInfo(),
}

export type LeadsHarness = {
  worker: TestWorker
  env: Env
  clock: FixedClock
  fetch: FakeFetch
  pipeline: FakePipeline
  overrides: DepsOverrides
  // One scheduler tick that runs only the given steps (by default the hunt step).
  tick(steps?: readonly TickStep[]): Promise<TickSummary | null>
}

export function leadsHarness(
  options: {
    routes?: Record<string, FakeRouteSpec | FakeRouteSpec[]>
    pipeline?: FakePipeline
    env?: Partial<Env>
    clock?: FixedClock
    overrides?: DepsOverrides
  } = {},
): LeadsHarness {
  const clock = options.clock ?? fixedClock(LEADS_NOW)
  const fetcher = fakeFetch(options.routes ?? {})
  const pipeline = options.pipeline ?? fakePipeline()
  // The mail engine is reached only through fakes, so these tests never depend on workstream B.
  const overrides: DepsOverrides = {
    clock,
    ids: sequentialIds(),
    random: seededRandom(7),
    fetch: fetcher,
    pipeline: () => pipeline,
    mail: () => fakeMailInfo(),
    ...options.overrides,
  }
  const workerEnv = testEnv(options.env ?? {})
  return {
    worker: makeWorker(overrides),
    env: workerEnv,
    clock,
    fetch: fetcher,
    pipeline,
    overrides,
    tick: async (steps = [huntTickStep]) => {
      const ctx = createExecutionContext()
      const controller = createScheduledController({
        scheduledTime: clock.now(),
        cron: '* * * * *',
      })
      const summary = await runTick(controller, createDeps(workerEnv, overrides), ctx, steps)
      await waitOnExecutionContext(ctx)
      return summary
    },
  }
}
