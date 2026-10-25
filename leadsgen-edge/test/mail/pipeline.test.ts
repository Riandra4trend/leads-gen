import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { MessageKind, OutboundEmail } from '../../src/contracts/mail'
import { createBudget } from '../../src/lib/budget'
import { claimInlineStatement } from '../../src/mail/claims'
import { resetDb } from '../support/db'
import {
  accepted,
  fakeMailer,
  rejected,
  throws,
  unknownOutcome,
  type FakeMailerStep,
} from '../support/fake-mailer'
import {
  auditActions,
  claimForTest,
  harness,
  HOUR,
  insertAttachment,
  insertMessage,
  linkAttachment,
  messageRow,
  MINUTE,
  NOW,
  requestBudget,
  runMailTick,
  sentToday,
  setCap,
  setPause,
  TODAY,
  type MessageSeed,
} from './helpers'

const db = env.DB
const NEXT_MIDNIGHT = Date.UTC(2026, 9, 26)
const FIRST_OF_NEXT_MONTH = Date.UTC(2026, 10, 1)

async function providerState() {
  return db
    .prepare(
      'SELECT provider_health, provider_detail, mail_paused_until FROM scheduler_state WHERE id = 1',
    )
    .first<{
      provider_health: string
      provider_detail: string | null
      mail_paused_until: number | null
    }>()
}

async function dispatchOne(
  script: FakeMailerStep[],
  seed: Partial<MessageSeed> = {},
  options: { kind?: MessageKind } = {},
) {
  const h = harness({ script })
  const kind = options.kind ?? seed.kind ?? 'compose'
  await insertMessage(db, {
    id: 'msg_1',
    kind,
    ycSlug: kind === 'outreach' || kind === 'hunt' ? 'acme' : null,
    maxAttempts: kind === 'outreach' || kind === 'hunt' ? 4 : 6,
    ...seed,
  })
  await claimForTest(db, 'msg_1', 'lease_1')
  const deps = h.deps()
  const outcome = await deps.pipeline.dispatchClaimed('msg_1', 'lease_1', requestBudget(deps))
  return { h, outcome, row: await messageRow(db, 'msg_1') }
}

type RowExpectation = {
  name: string
  step: FakeMailerStep
  status: string
  attempts: number
  nextAttemptAt: number | null
  generation: number
  reserved: boolean
  failureClass?: string | null
  health?: { provider_health: string; mail_paused_until: number | null }
}

const unchangedHealth = { provider_health: 'ok', mail_paused_until: null }

// Retrying kinds (compose, reply, campaign, test). The clock is fixed and random() is 0.
const RETRYING_ROWS: RowExpectation[] = [
  {
    name: 'accepted',
    step: accepted(),
    status: 'sent',
    attempts: 1,
    nextAttemptAt: null,
    generation: 1,
    reserved: true,
    failureClass: null,
  },
  {
    name: '2xx unparsable',
    step: unknownOutcome('bad_response', 200),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + 30_000,
    generation: 1,
    reserved: true,
    failureClass: 'unknown',
  },
  {
    name: '422 invalid',
    step: rejected('invalid', 422, { code: 'validation_error' }),
    status: 'failed',
    attempts: 1,
    nextAttemptAt: null,
    generation: 2,
    reserved: false,
    failureClass: 'invalid',
  },
  {
    name: '403 config',
    step: rejected('config', 403, { code: 'validation_error', message: 'domain not verified' }),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + 30 * MINUTE,
    generation: 2,
    reserved: false,
    failureClass: 'config',
    health: { provider_health: 'config_error', mail_paused_until: NOW + 30 * MINUTE },
  },
  {
    name: '409 conflict',
    step: rejected('conflict', 409, { code: 'invalid_idempotent_request' }),
    status: 'failed',
    attempts: 1,
    nextAttemptAt: null,
    generation: 1,
    reserved: true,
    failureClass: 'conflict',
  },
  {
    name: '409 in flight',
    step: unknownOutcome('in_flight', 409),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + MINUTE,
    generation: 1,
    reserved: true,
    failureClass: 'unknown',
  },
  {
    name: '429 rate limited',
    step: rejected('rate_limited', 429, { retryAfterMs: 3000 }),
    status: 'queued',
    attempts: 0,
    nextAttemptAt: NOW + 3000,
    generation: 2,
    reserved: false,
    failureClass: 'rate_limited',
  },
  {
    name: '429 daily quota',
    step: rejected('quota', 429, { code: 'daily_quota_exceeded', quotaScope: 'daily' }),
    status: 'queued',
    attempts: 0,
    nextAttemptAt: NEXT_MIDNIGHT,
    generation: 2,
    reserved: false,
    failureClass: 'quota',
    health: { provider_health: 'quota_exhausted', mail_paused_until: NEXT_MIDNIGHT },
  },
  {
    name: '429 monthly quota',
    step: rejected('quota', 429, { code: 'monthly_quota_exceeded', quotaScope: 'monthly' }),
    status: 'queued',
    attempts: 0,
    nextAttemptAt: FIRST_OF_NEXT_MONTH,
    generation: 2,
    reserved: false,
    failureClass: 'quota',
    health: { provider_health: 'quota_exhausted', mail_paused_until: FIRST_OF_NEXT_MONTH },
  },
  {
    name: '5xx',
    step: unknownOutcome('server_error', 503),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + 30_000,
    generation: 1,
    reserved: true,
    failureClass: 'unknown',
  },
  {
    name: 'network error',
    step: unknownOutcome('network'),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + 30_000,
    generation: 1,
    reserved: true,
    failureClass: 'unknown',
  },
  {
    name: 'timeout',
    step: unknownOutcome('timeout'),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + 30_000,
    generation: 1,
    reserved: true,
    failureClass: 'unknown',
  },
  {
    name: 'mailer throws',
    step: throws('socket closed'),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + 30_000,
    generation: 1,
    reserved: true,
    failureClass: 'unknown',
  },
]

// Outreach and hunt end a definite rejection at once (Rust single-attempt parity).
const OUTREACH_ROWS: RowExpectation[] = [
  {
    name: 'accepted',
    step: accepted(),
    status: 'sent',
    attempts: 1,
    nextAttemptAt: null,
    generation: 1,
    reserved: true,
  },
  {
    name: '403 config',
    step: rejected('config', 403),
    status: 'failed',
    attempts: 1,
    nextAttemptAt: null,
    generation: 2,
    reserved: false,
    failureClass: 'config',
    health: { provider_health: 'config_error', mail_paused_until: NOW + 30 * MINUTE },
  },
  {
    name: '429 rate limited',
    step: rejected('rate_limited', 429),
    status: 'failed',
    attempts: 1,
    nextAttemptAt: null,
    generation: 2,
    reserved: false,
    failureClass: 'rate_limited',
  },
  {
    name: '429 daily quota',
    step: rejected('quota', 429, { quotaScope: 'daily' }),
    status: 'failed',
    attempts: 1,
    nextAttemptAt: null,
    generation: 2,
    reserved: false,
    failureClass: 'quota',
    health: { provider_health: 'quota_exhausted', mail_paused_until: NEXT_MIDNIGHT },
  },
  {
    name: 'timeout (D8)',
    step: unknownOutcome('timeout'),
    status: 'queued',
    attempts: 1,
    nextAttemptAt: NOW + 30_000,
    generation: 1,
    reserved: true,
    failureClass: 'unknown',
  },
]

async function expectRow(expected: RowExpectation, row: Awaited<ReturnType<typeof messageRow>>) {
  expect(row.status).toBe(expected.status)
  expect(row.attempts).toBe(expected.attempts)
  expect(row.next_attempt_at).toBe(expected.nextAttemptAt)
  expect(row.idem_generation).toBe(expected.generation)
  expect(row.cap_day).toBe(expected.reserved ? TODAY : null)
  if (expected.failureClass !== undefined) expect(row.failure_class).toBe(expected.failureClass)
  expect(row.lease_token).toBeNull()
  expect(await providerState()).toMatchObject(expected.health ?? unchangedHealth)
}

describe('dispatchClaimed: one case per classification row', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it.each(RETRYING_ROWS)('compose: $name', async (expected) => {
    const { row } = await dispatchOne([expected.step])
    await expectRow(expected, row)
  })

  it.each(OUTREACH_ROWS)('outreach: $name', async (expected) => {
    const { row } = await dispatchOne(
      [expected.step],
      { capDay: TODAY, firstUsedAt: NOW },
      { kind: 'outreach' },
    )
    await expectRow(expected, row)
  })

  it('records the provider id and audits the send', async () => {
    const { outcome, row } = await dispatchOne([accepted('re_abc')], { subject: 'Pricing' })
    expect(outcome).toEqual({ state: 'sent', messageId: 'msg_1', providerId: 're_abc' })
    expect(row).toMatchObject({ provider_id: 're_abc', sent_at: NOW, quota_cost: 1 })
    expect(await auditActions(db)).toEqual(['mail.sent'])
  })

  it('pauses on a config rejection once and audits the pause', async () => {
    const { outcome } = await dispatchOne([
      rejected('config', 401, { message: 'Resend responded 401 Unauthorized: bad key' }),
    ])
    expect(outcome).toMatchObject({
      state: 'queued',
      reason: 'mail_paused',
      nextAttemptAt: NOW + 30 * MINUTE,
    })
    expect(await providerState()).toMatchObject({
      provider_health: 'config_error',
      provider_detail: 'Resend responded 401 Unauthorized: bad key',
    })
    expect(await auditActions(db)).toEqual(['mail.paused'])
  })

  it('clears the pause and records Resend usage on the next accepted send', async () => {
    await setPause(db, NOW - 1, 'config_error')
    await dispatchOne([
      { kind: 'accepted', providerId: 're_1', quota: { daily: 12, monthly: 340 } },
    ])
    expect(await providerState()).toEqual({
      provider_health: 'ok',
      provider_detail: 'Resend usage: 12 today, 340 this month',
      mail_paused_until: null,
    })
  })

  it('passes the stored content, threading headers, attachments and tags to the mailer', async () => {
    const h = harness()
    await insertMessage(db, {
      id: 'msg_1',
      fromName: 'Weaveward Sales',
      to: ['jane@acme.ai'],
      cc: ['cc@acme.ai'],
      bcc: ['boss@weaveward.com'],
      replyTo: 'support@weaveward.com',
      subject: 'Re: Pricing',
      body: 'Thanks!',
      headers: { 'In-Reply-To': '<a@acme.ai>', References: '<a@acme.ai>' },
    })
    await insertAttachment(db, env.FILES, { id: 'att_1', content: 'QUJD' })
    await linkAttachment(db, 'msg_1', 'att_1')
    await claimForTest(db, 'msg_1', 'lease_1')
    const deps = h.deps()
    await deps.pipeline.dispatchClaimed('msg_1', 'lease_1', requestBudget(deps))
    expect(h.mailer.calls).toHaveLength(1)
    const sent: OutboundEmail = h.mailer.calls[0].email
    expect(sent).toEqual({
      from: 'Weaveward Sales <sales@weaveward.com>',
      to: ['jane@acme.ai'],
      cc: ['cc@acme.ai'],
      bcc: ['boss@weaveward.com'],
      replyTo: 'support@weaveward.com',
      subject: 'Re: Pricing',
      text: 'Thanks!',
      headers: { 'In-Reply-To': '<a@acme.ai>', References: '<a@acme.ai>' },
      attachments: [{ filename: 'att_1.pdf', contentBase64: 'QUJD' }],
      tags: [
        { name: 'app', value: 'leadsgen' },
        { name: 'message_id', value: 'msg_1' },
        { name: 'kind', value: 'compose' },
      ],
    })
    expect(h.mailer.calls[0].idempotencyKey).toBe('msg_1:g1')
    expect(await sentToday(db)).toBe(3)
  })
})

describe('dispatchClaimed pre-checks', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('requeues at the pause end without a provider call and gives back what it took', async () => {
    await setPause(db, NOW + 10 * MINUTE, 'quota_exhausted')
    const { h, outcome, row } = await dispatchOne([])
    expect(h.mailer.calls).toEqual([])
    expect(outcome).toMatchObject({ state: 'queued', reason: 'mail_paused' })
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 0,
      next_attempt_at: NOW + 10 * MINUTE,
      cap_day: null,
      idem_first_used_at: null,
      failure_class: 'quota',
      error_code: 'mail_paused',
    })
  })

  it('keeps an older reservation and key when the pause hits a retry', async () => {
    await setPause(db, NOW + 10 * MINUTE, 'config_error')
    const { row } = await dispatchOne([], {
      capDay: TODAY,
      attempts: 1,
      firstUsedAt: NOW - MINUTE,
    })
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 1,
      cap_day: TODAY,
      idem_generation: 1,
      idem_first_used_at: NOW - MINUTE,
    })
  })

  it('lets reviewed outreach try once during a pause', async () => {
    await setPause(db, NOW + 10 * MINUTE, 'quota_exhausted')
    const { h, row } = await dispatchOne(
      [],
      { capDay: TODAY, firstUsedAt: NOW },
      { kind: 'outreach' },
    )
    expect(h.mailer.calls).toHaveLength(1)
    expect(row.status).toBe('sent')
  })

  it('fails a suppressed recipient before calling the provider', async () => {
    await db
      .prepare(
        "INSERT INTO suppressions (address, reason, created_at) VALUES ('@acme.ai', 'manual', ?1)",
      )
      .bind(NOW)
      .run()
    const { h, outcome, row } = await dispatchOne([], { to: ['ok@other.io', 'jane@acme.ai'] })
    expect(h.mailer.calls).toEqual([])
    expect(outcome).toMatchObject({ state: 'failed', failureClass: 'suppressed' })
    expect(row).toMatchObject({
      status: 'failed',
      failure_class: 'suppressed',
      error_code: 'suppressed_recipient',
      cap_day: null,
      idem_generation: 1,
    })
    expect(await auditActions(db)).toEqual(['mail.failed'])
  })

  it('fails a sender that is no longer allowed', async () => {
    const { h, row } = await dispatchOne([], { from: 'someone@elsewhere.io' })
    expect(h.mailer.calls).toEqual([])
    expect(row).toMatchObject({
      status: 'failed',
      failure_class: 'invalid',
      error_code: 'sender_not_allowed',
      cap_day: null,
    })
  })

  it('fails when an old attachment is missing from KV', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_gone', content: null, createdAt: NOW - HOUR })
    await insertMessage(db, { id: 'msg_1' })
    await linkAttachment(db, 'msg_1', 'att_gone')
    await claimForTest(db, 'msg_1', 'lease_1')
    const h = harness()
    const deps = h.deps()
    const outcome = await deps.pipeline.dispatchClaimed('msg_1', 'lease_1', requestBudget(deps))
    expect(h.mailer.calls).toEqual([])
    expect(outcome).toMatchObject({ state: 'failed', failureClass: 'invalid' })
    expect(await messageRow(db, 'msg_1')).toMatchObject({
      error_code: 'attachment_missing',
      cap_day: null,
    })
  })

  it('waits a minute for a young attachment that KV does not show yet', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_new', content: null, createdAt: NOW - MINUTE })
    await insertMessage(db, { id: 'msg_1' })
    await linkAttachment(db, 'msg_1', 'att_new')
    await claimForTest(db, 'msg_1', 'lease_1')
    const h = harness()
    const deps = h.deps()
    const outcome = await deps.pipeline.dispatchClaimed('msg_1', 'lease_1', requestBudget(deps))
    expect(outcome).toMatchObject({ state: 'queued', nextAttemptAt: NOW + MINUTE })
    expect(await messageRow(db, 'msg_1')).toMatchObject({
      status: 'queued',
      attempts: 0,
      error_code: 'attachment_pending',
      cap_day: null,
    })
  })

  it('stops calling Resend once the key is older than 23 hours', async () => {
    const { h, outcome, row } = await dispatchOne([], {
      capDay: '2026-10-24',
      attempts: 3,
      firstUsedAt: NOW - 24 * HOUR,
      failureClass: 'unknown',
    })
    expect(h.mailer.calls).toEqual([])
    expect(outcome).toMatchObject({ state: 'failed', failureClass: 'expired' })
    expect(row).toMatchObject({
      status: 'failed',
      error_code: 'unknown_outcome_expired',
      cap_day: '2026-10-24',
      idem_generation: 1,
    })
  })

  it('gives up once attempts exceed max_attempts', async () => {
    const { h, row } = await dispatchOne([], {
      attempts: 6,
      maxAttempts: 6,
      capDay: TODAY,
      firstUsedAt: NOW - HOUR,
    })
    expect(h.mailer.calls).toEqual([])
    expect(row).toMatchObject({
      status: 'failed',
      attempts: 7,
      failure_class: 'unknown',
      error_code: 'attempts_exhausted',
      cap_day: TODAY,
    })
  })

  it('fails an unknown outcome on the last attempt and keeps the reservation', async () => {
    const { outcome, row } = await dispatchOne([unknownOutcome('timeout')], {
      attempts: 5,
      maxAttempts: 6,
      capDay: TODAY,
      firstUsedAt: NOW - HOUR,
    })
    expect(outcome).toMatchObject({ state: 'failed', failureClass: 'unknown' })
    expect(row).toMatchObject({
      status: 'failed',
      attempts: 6,
      error_code: 'attempts_exhausted',
      cap_day: TODAY,
    })
  })

  it('requeues for the next UTC day when the cap is full', async () => {
    await setCap(db, 0)
    const { h, outcome, row } = await dispatchOne([])
    expect(h.mailer.calls).toEqual([])
    expect(outcome).toMatchObject({
      state: 'queued',
      reason: 'daily_cap',
      nextAttemptAt: NEXT_MIDNIGHT,
    })
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 0,
      error_code: 'daily_cap',
      cap_day: null,
    })
  })

  it('postpones without a budget and gives the claim back for the next tick', async () => {
    await insertMessage(db, { id: 'msg_1' })
    await claimForTest(db, 'msg_1', 'lease_1')
    const h = harness()
    const deps = h.deps()
    const empty = createBudget(
      { fetches: 0, storage: 0, sends: 0, cpu: 0, deadlineMs: 1000 },
      deps.clock,
    )
    const outcome = await deps.pipeline.dispatchClaimed('msg_1', 'lease_1', empty)
    expect(outcome).toMatchObject({
      state: 'queued',
      reason: 'retry_scheduled',
      nextAttemptAt: NOW,
    })
    expect(h.mailer.calls).toEqual([])
    expect(await messageRow(db, 'msg_1')).toMatchObject({ status: 'queued', attempts: 0 })
  })
})

describe('inline sends and crash recovery', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('reverts an inline claim that lost the cap race (revertOnCap)', async () => {
    await setCap(db, 0)
    const h = harness()
    const deps = h.deps()
    await insertMessage(db, { id: 'msg_d', status: 'draft', version: 2 })
    await claimInlineStatement(db, {
      id: 'msg_d',
      version: 2,
      leaseToken: 'lease_i',
      now: NOW,
    }).run()
    const outcome = await deps.pipeline.dispatchClaimed('msg_d', 'lease_i', requestBudget(deps), {
      revertOnCap: 'draft',
    })
    expect(outcome).toEqual({ state: 'cap_reached', messageId: 'msg_d', resetsAt: NEXT_MIDNIGHT })
    expect(await messageRow(db, 'msg_d')).toMatchObject({
      status: 'draft',
      attempts: 0,
      lease_token: null,
    })

    await insertMessage(db, {
      id: 'msg_s',
      status: 'scheduled',
      scheduledAt: NOW - MINUTE,
      version: 1,
    })
    await claimInlineStatement(db, {
      id: 'msg_s',
      version: 1,
      leaseToken: 'lease_s',
      now: NOW,
    }).run()
    await deps.pipeline.dispatchClaimed('msg_s', 'lease_s', requestBudget(deps), {
      revertOnCap: 'scheduled',
    })
    expect(await messageRow(db, 'msg_s')).toMatchObject({
      status: 'scheduled',
      next_attempt_at: NOW - MINUTE,
      attempts: 0,
    })
  })

  it('finishes an unknown inline outcome on a later tick with the same key', async () => {
    const h = harness({ script: [unknownOutcome('timeout')] })
    await insertMessage(db, { id: 'msg_d', status: 'draft' })
    await claimInlineStatement(db, {
      id: 'msg_d',
      version: 1,
      leaseToken: 'lease_i',
      now: NOW,
    }).run()
    const first = await h
      .deps()
      .pipeline.dispatchClaimed('msg_d', 'lease_i', requestBudget(h.deps()), {
        revertOnCap: 'draft',
      })
    expect(first).toMatchObject({
      state: 'queued',
      reason: 'unknown_outcome',
      nextAttemptAt: NOW + 30_000,
    })

    h.clock.advance(MINUTE)
    const summary = await runMailTick(h.deps())
    expect(summary.steps.dispatch).toMatchObject({ claimed: 1, sent: 1 })
    expect(h.mailer.calls.map((call) => call.idempotencyKey)).toEqual(['msg_d:g1', 'msg_d:g1'])
    expect(await messageRow(db, 'msg_d')).toMatchObject({
      status: 'sent',
      attempts: 2,
      cap_day: TODAY,
    })
    expect(await sentToday(db)).toBe(1)
  })

  it('recovers a send that Resend accepted before the isolate died, without a second email', async () => {
    const mailer = fakeMailer()
    const h = harness({ mailer })
    const original = await mailer.send(
      {
        from: 'sales@weaveward.com',
        to: ['jane@acme.ai'],
        cc: [],
        bcc: [],
        replyTo: null,
        subject: 'Hello',
        text: 'Body text',
        headers: {},
        attachments: [],
        tags: [],
      },
      'msg_1:g1',
    )
    // The state right after batch 1: claimed, reserved and stamped, but never finalized.
    await insertMessage(db, {
      id: 'msg_1',
      status: 'sending',
      leaseToken: 'lease_dead',
      leaseExpiresAt: NOW - 1,
      attempts: 1,
      capDay: TODAY,
      firstUsedAt: NOW - 6 * MINUTE,
    })
    const summary = await runMailTick(h.deps())
    expect(summary.steps.sweep).toEqual({ requeued: 1 })
    expect(summary.steps.dispatch).toMatchObject({ claimed: 1, sent: 1 })
    expect(original).toMatchObject({ kind: 'accepted', providerId: 're_000001' })
    expect(await messageRow(db, 'msg_1')).toMatchObject({
      status: 'sent',
      provider_id: 're_000001',
    })
    expect(mailer.calls.map((call) => call.idempotencyKey)).toEqual(['msg_1:g1', 'msg_1:g1'])
    expect(await sentToday(db)).toBe(1)
  })
})

describe('mail ticks', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('claims nothing while mail is paused', async () => {
    await setPause(db, NOW + 5 * MINUTE, 'quota_exhausted')
    await insertMessage(db, { id: 'msg_1' })
    const h = harness()
    const summary = await runMailTick(h.deps())
    expect(summary.steps.dispatch).toMatchObject({ claimed: 0, paused: 1 })
    expect(h.mailer.calls).toEqual([])
    expect((await messageRow(db, 'msg_1')).status).toBe('queued')
  })

  it('claims nothing when the mailer is not configured', async () => {
    await insertMessage(db, { id: 'msg_1' })
    const h = harness()
    const deps = h.deps({ ...env, MAILER: 'resend', RESEND_API_KEY: '' })
    const summary = await runMailTick(deps)
    expect(summary.steps.dispatch).toMatchObject({ claimed: 0, not_configured: 1 })
  })

  it('sends at most SEND_PER_TICK due messages per tick', async () => {
    for (let i = 1; i <= 8; i++) await insertMessage(db, { id: `msg_${i}` })
    const h = harness()
    const summary = await runMailTick(h.deps())
    expect(summary.steps.dispatch).toEqual({
      claimed: 5,
      sent: 5,
      queued: 0,
      failed: 0,
      cap_reached: 0,
    })
    const second = await runMailTick(h.deps())
    expect(second.steps.dispatch).toMatchObject({ claimed: 3, sent: 3 })
  })

  it('keeps retrying reserved messages when the cap is closed', async () => {
    await setCap(db, 0)
    await insertMessage(db, { id: 'msg_new' })
    await insertMessage(db, {
      id: 'msg_retry',
      capDay: TODAY,
      attempts: 1,
      firstUsedAt: NOW - MINUTE,
    })
    const h = harness()
    const summary = await runMailTick(h.deps())
    expect(summary.steps.dispatch).toMatchObject({ claimed: 1, sent: 1 })
    expect((await messageRow(db, 'msg_new')).status).toBe('queued')
  })
})
