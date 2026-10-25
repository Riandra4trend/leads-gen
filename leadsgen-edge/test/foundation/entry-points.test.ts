import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { OutboundEmail } from '../../src/contracts/mail'
import { createDeps } from '../../src/deps'
import { InboundDeliveryError } from '../../src/inbound/handler'
import { createBudget, REQUEST_LIMITS } from '../../src/lib/budget'
import { createLogMailer } from '../../src/lib/log-mailer'
import { fixedClock, TEST_NOW } from '../support/clock'
import { resetDb } from '../support/db'
import { fakeEmailMessage } from '../support/fake-email'
import { fakeLeadsInfo } from '../support/fake-leads-info'
import { fakeMailInfo } from '../support/fake-mail-info'
import { fakeMailer } from '../support/fake-mailer'
import { fakePipeline } from '../support/fake-pipeline'
import { sequentialIds } from '../support/ids'
import { unavailableDb } from '../support/unavailable-db'
import { makeWorker, testEnv } from '../support/worker'

const MIME = [
  'From: Jane Doe <jane@acme.ai>',
  'To: sales@weaveward.com',
  'Subject: Pricing question',
  'Message-ID: <abc@acme.ai>',
  '',
  'Hello there',
  '',
].join('\r\n')

const EMAIL: OutboundEmail = {
  from: 'Riandra <riandradiva@weaveward.com>',
  to: ['jane@acme.ai'],
  cc: [],
  bcc: ['boss@weaveward.com'],
  replyTo: null,
  subject: 'Hi',
  text: 'Body',
  headers: {},
  attachments: [],
  tags: [],
}

describe('createDeps', () => {
  it('uses the log mailer for MAILER=log and the Resend adapter otherwise', () => {
    expect(createDeps(testEnv({ MAILER: 'log' })).mailer.providerName).toBe('Log')
    const resend = createDeps(testEnv({ MAILER: 'resend', RESEND_API_KEY: undefined })).mailer
    expect(resend.providerName).toBe('Resend')
    expect(resend.isConfigured()).toBe(false)
  })

  it('lets overrides replace base dependencies and every service', async () => {
    const clock = fixedClock(TEST_NOW)
    const mailer = fakeMailer()
    const pipeline = fakePipeline()
    const deps = createDeps(env, {
      clock,
      ids: sequentialIds(),
      random: () => 0.5,
      mailer,
      pipeline: () => pipeline,
      mail: () => fakeMailInfo(),
      leads: () => fakeLeadsInfo({ huntRunning: true }),
    })
    expect(deps.clock.now()).toBe(TEST_NOW)
    expect(deps.ids.newId('msg')).toBe('msg_000001')
    expect(deps.random()).toBe(0.5)
    expect(deps.mailer).toBe(mailer)
    expect(deps.pipeline).toBe(pipeline)
    expect((await deps.leads.settingsCore()).huntRunning).toBe(true)
    expect((await deps.mail.quota(TEST_NOW)).day).toBe('2026-10-25')
  })

  it('wires the real pipeline, mail info and leads info by default', async () => {
    await resetDb(env.DB)
    const deps = createDeps(env)
    const budget = createBudget(REQUEST_LIMITS, deps.clock)
    // No row holds this claim, so the dispatcher sends nothing and reports another attempt as owner.
    expect(await deps.pipeline.dispatchClaimed('msg_1', 'lease', budget)).toMatchObject({
      state: 'queued',
      messageId: 'msg_1',
      reason: 'retry_scheduled',
    })
    expect(await deps.pipeline.messageState('msg_1')).toBeNull()
    expect(await deps.pipeline.suppressedAmong(['a@b.co'])).toEqual([])
    expect(await deps.mail.identities()).toEqual([])
    expect(await deps.leads.settingsCore()).toEqual({
      senderDisplay: '',
      senderSet: false,
      resumeLoaded: false,
      huntRunning: false,
      outreachDailyLimit: 20,
    })
  })
})

type InboundRow = { subject: string; parse_status: string; forward_status: string }

async function inboundRows(): Promise<InboundRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT subject, parse_status, forward_status FROM inbound_messages ORDER BY received_at',
  ).all<InboundRow>()
  return results
}

describe('email() entry point', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
  })

  it('stores a copy and forwards it to INBOUND_FORWARD_TO', async () => {
    const message = fakeEmailMessage({ raw: MIME })
    await makeWorker().email(message)
    expect(message.forward).toHaveBeenCalledTimes(1)
    expect(message.forward.mock.calls[0][0]).toBe('forward@example.com')
    expect(message.setReject).not.toHaveBeenCalled()
    expect(await inboundRows()).toEqual([
      { subject: 'Pricing question', parse_status: 'parsed', forward_status: 'forwarded' },
    ])
  })

  it('stores a headers-only copy and does not throw when INBOUND_FORWARD_TO is unset', async () => {
    // Just over the smallest parse limit, so only the headers are kept (8.2).
    const message = fakeEmailMessage({ raw: `${MIME}${'x'.repeat(66_000)}\r\n` })
    const unforwarded = testEnv({ INBOUND_FORWARD_TO: undefined, INBOUND_PARSE_MAX_BYTES: '65536' })
    await expect(makeWorker().email(message, unforwarded)).resolves.toBeUndefined()
    expect(message.forward).not.toHaveBeenCalled()
    expect(message.setReject).not.toHaveBeenCalled()
    expect(await inboundRows()).toEqual([
      {
        subject: 'Pricing question',
        parse_status: 'headers_only',
        forward_status: 'not_configured',
      },
    ])
  })

  it('throws when it can neither store nor forward, so the sender retries', async () => {
    const message = fakeEmailMessage({ raw: MIME })
    await expect(
      makeWorker().email(message, testEnv({ DB: unavailableDb(), INBOUND_FORWARD_TO: undefined })),
    ).rejects.toBeInstanceOf(InboundDeliveryError)
    expect(message.forward).not.toHaveBeenCalled()
    expect(message.setReject).not.toHaveBeenCalled()
  })

  it('stores but does not forward a message that cannot be forwarded', async () => {
    const message = fakeEmailMessage({ raw: MIME, canBeForwarded: false })
    await makeWorker().email(message)
    expect(message.forward).not.toHaveBeenCalled()
    expect(await inboundRows()).toEqual([
      { subject: 'Pricing question', parse_status: 'parsed', forward_status: 'not_forwardable' },
    ])
  })
})

describe('test fakes shared with the workstreams', () => {
  it('fakeMailer scripts results and answers a repeated key with the original id', async () => {
    const mailer = fakeMailer([
      {
        kind: 'unknown',
        reason: 'timeout',
        httpStatus: null,
        message: 'Resend did not answer within 15 s',
      },
    ])
    expect((await mailer.send(EMAIL, 'msg_1:g1')).kind).toBe('unknown')
    const accepted = await mailer.send(EMAIL, 'msg_1:g1')
    expect(accepted).toMatchObject({ kind: 'accepted', providerId: 're_000001' })
    expect(await mailer.send(EMAIL, 'msg_1:g1')).toMatchObject({ providerId: 're_000001' })
    expect(mailer.calls.map((call) => call.idempotencyKey)).toEqual([
      'msg_1:g1',
      'msg_1:g1',
      'msg_1:g1',
    ])
  })

  it('fakePipeline records outreach creation and dispatch and tracks message state', async () => {
    const pipeline = fakePipeline({
      dispatch: [{ state: 'failed', detail: 'Resend responded 422 Unprocessable Entity: {}' }],
      suppressed: ['@spam.example'],
    })
    const created = await pipeline.createClaimedOutreach(
      {
        messageId: 'msg_h1',
        kind: 'hunt',
        ycSlug: 'acme-ai',
        companyName: 'Acme AI',
        website: 'https://acme.ai',
        fromAddress: 'riandradiva@weaveward.com',
        fromName: 'Riandra',
        to: 'jane@acme.ai',
        replyTo: null,
        subject: 'Hi',
        body: 'Body',
        resumeAttachmentId: 'att_1',
        huntRunId: 'hnt_1',
        createdBy: null,
      },
      TEST_NOW,
    )
    expect(created).toEqual({ ok: true, messageId: 'msg_h1', leaseToken: 'lease_1' })
    expect((await pipeline.messageState('msg_h1'))?.status).toBe('sending')
    const budget = createBudget(REQUEST_LIMITS, fixedClock(TEST_NOW))
    const outcome = await pipeline.dispatchClaimed('msg_h1', 'lease_1', budget)
    expect(outcome).toMatchObject({ state: 'failed', failureClass: 'invalid' })
    expect(await pipeline.messageState('msg_h1')).toMatchObject({
      status: 'failed',
      lastError: 'Resend responded 422 Unprocessable Entity: {}',
    })
    expect(await pipeline.suppressedAmong(['bob@spam.example', 'ok@fine.co'])).toEqual([
      'bob@spam.example',
    ])
  })

  it('the log mailer accepts without sending and reuses ids for a repeated key', async () => {
    const mailer = createLogMailer(sequentialIds())
    const first = await mailer.send(EMAIL, 'msg_9:g1')
    const second = await mailer.send(EMAIL, 'msg_9:g1')
    expect(first).toEqual({
      kind: 'accepted',
      providerId: 'log_000001',
      quota: { daily: null, monthly: null },
    })
    expect(second).toEqual(first)
    expect(mailer.isConfigured()).toBe(true)
  })
})
