import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TMessage, TMessageSummary, TSendResult } from '../../src/contracts/api'
import { resetDb } from '../support/db'
import { rejected, unknownOutcome } from '../support/fake-mailer'
import { apiClient, type ApiClient } from './api'
import {
  auditActions,
  HOUR,
  insertAttachment,
  insertMessage,
  linkAttachment,
  messageRow,
  MINUTE,
  NOW,
  runMailTick,
  setCap,
  setPause,
  TODAY,
  type MessageSeed,
} from './helpers'

const db = env.DB
const iso = (ms: number) => new Date(ms).toISOString()

const VALID_DRAFT = {
  from_address: 'sales@weaveward.com',
  from_name: 'Weaveward Sales',
  to: ['Jane Doe <Jane@Acme.ai>'],
  cc: ['jane@acme.ai', 'Bob <bob@acme.ai>'],
  subject: 'Pricing',
  body_text: 'Hi Jane,\n\nHere are the prices.',
}

let api: ApiClient

async function createDraft(body: Record<string, unknown> = VALID_DRAFT): Promise<TMessage> {
  const response = await api.send('POST', '/api/mail/messages', body)
  expect(response.status).toBe(201)
  return response.body as unknown as TMessage
}

describe('drafts', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('creates a compose draft at version 1 and keeps incomplete content', async () => {
    const draft = await createDraft({ to: ['not an address'], subject: 'Half written' })
    expect(draft).toMatchObject({
      kind: 'compose',
      status: 'draft',
      version: 1,
      from_address: '',
      to: ['not an address'],
      subject: 'Half written',
      body_text: '',
      thread_key: `msg:${draft.id}`,
      attachments: [],
      created_by: { id: api.user.id, email: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
      created_at: iso(NOW),
    })
    expect(draft.thread).toEqual([
      {
        type: 'outbound',
        id: draft.id,
        at: iso(NOW),
        from: null,
        subject: 'Half written',
        status: 'draft',
      },
    ])
  })

  it('saves under optimistic concurrency and changes only the fields sent', async () => {
    const draft = await createDraft()
    const saved = await api.send('PUT', `/api/mail/messages/${draft.id}`, {
      subject: 'Pricing v2',
      version: 1,
    })
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({
      subject: 'Pricing v2',
      body_text: VALID_DRAFT.body_text,
      version: 2,
    })

    const stale = await api.send('PUT', `/api/mail/messages/${draft.id}`, {
      subject: 'x',
      version: 1,
    })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ code: 'version_conflict', details: { current_version: 2 } })
  })

  it('only edits drafts', async () => {
    await insertMessage(db, { id: 'msg_sent', status: 'sent', providerId: 're_1', sentAt: NOW })
    const response = await api.send('PUT', '/api/mail/messages/msg_sent', {
      subject: 'x',
      version: 1,
    })
    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({ code: 'invalid_state', details: { status: 'sent' } })
    expect((await api.send('PUT', '/api/mail/messages/msg_nope', { version: 1 })).status).toBe(404)
  })

  it('links existing attachments and refuses unknown ones', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_1' })
    const draft = await createDraft({ ...VALID_DRAFT, attachment_ids: ['att_1'] })
    expect(draft.attachments).toEqual([
      { id: 'att_1', filename: 'att_1.pdf', content_type: 'application/pdf', size_bytes: 4 },
    ])
    const unknown = await api.send('PUT', `/api/mail/messages/${draft.id}`, {
      attachment_ids: ['att_1', 'att_missing'],
      version: 1,
    })
    expect(unknown.status).toBe(400)
    expect(unknown.body).toMatchObject({
      code: 'validation_failed',
      details: { fields: { 'attachment_ids.1': 'attachment not found' } },
    })
    const cleared = await api.send('PUT', `/api/mail/messages/${draft.id}`, {
      attachment_ids: [],
      version: 1,
    })
    expect(cleared.body).toMatchObject({ attachments: [], attachment_count: 0 })
    const tooMany = await api.send('POST', '/api/mail/messages', {
      attachment_ids: ['a', 'b', 'c', 'd', 'e', 'f'],
    })
    expect(tooMany.status).toBe(400)
  })

  it('never lets a stale autosave replace the links of a newer one', async () => {
    for (const id of ['att_a', 'att_b', 'att_c']) await insertAttachment(db, env.FILES, { id })
    const draft = await createDraft({ ...VALID_DRAFT, attachment_ids: ['att_a'] })
    const newer = await api.send('PUT', `/api/mail/messages/${draft.id}`, {
      attachment_ids: ['att_b'],
      version: 1,
    })
    expect(newer.status).toBe(200)
    const stale = await api.send('PUT', `/api/mail/messages/${draft.id}`, {
      attachment_ids: ['att_c'],
      version: 1,
    })
    expect(stale.status).toBe(409)
    const current = await api.get(`/api/mail/messages/${draft.id}`)
    expect((current.body as unknown as TMessage).attachments.map((a) => a.id)).toEqual(['att_b'])
  })

  it('duplicates any message into a fresh compose draft with the same links', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_1' })
    await insertMessage(db, {
      id: 'msg_old',
      kind: 'reply',
      status: 'sent',
      providerId: 're_1',
      sentAt: NOW - HOUR,
      to: ['jane@acme.ai'],
      subject: 'Re: Pricing',
      body: 'Thanks',
      replyTo: 'support@weaveward.com',
      headers: { 'In-Reply-To': '<a@acme.ai>' },
    })
    await linkAttachment(db, 'msg_old', 'att_1')
    const response = await api.send('POST', '/api/mail/messages/msg_old/duplicate', {})
    expect(response.status).toBe(201)
    const copy = response.body as unknown as TMessage
    expect(copy).toMatchObject({
      kind: 'compose',
      status: 'draft',
      version: 1,
      to: ['jane@acme.ai'],
      reply_to: 'support@weaveward.com',
      subject: 'Re: Pricing',
      body_text: 'Thanks',
      in_reply_to: null,
      thread_key: `msg:${copy.id}`,
      attachment_count: 1,
    })
    expect(copy.id).not.toBe('msg_old')
    expect((await api.send('POST', '/api/mail/messages/msg_nope/duplicate', {})).status).toBe(404)
  })

  it('deletes drafts and canceled messages, but keeps one that may have been sent today', async () => {
    const draft = await createDraft()
    expect((await api.send('DELETE', `/api/mail/messages/${draft.id}`)).status).toBe(204)
    expect((await api.get(`/api/mail/messages/${draft.id}`)).status).toBe(404)

    await insertMessage(db, { id: 'msg_c1', status: 'canceled' })
    expect((await api.send('DELETE', '/api/mail/messages/msg_c1')).status).toBe(204)

    await insertMessage(db, { id: 'msg_c2', status: 'canceled', capDay: TODAY })
    const kept = await api.send('DELETE', '/api/mail/messages/msg_c2')
    expect(kept.status).toBe(409)
    expect(kept.body).toMatchObject({ details: { reason: 'may_have_been_sent' } })

    await insertMessage(db, { id: 'msg_s', status: 'sent', providerId: 're_1', sentAt: NOW })
    expect((await api.send('DELETE', '/api/mail/messages/msg_s')).status).toBe(409)
    expect((await api.send('DELETE', '/api/mail/messages/msg_missing')).status).toBe(404)
  })
})

describe('folders and sorting', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
    await insertMessage(db, {
      id: 'msg_draft',
      status: 'draft',
      subject: 'Draft one',
      createdAt: NOW - 5000,
    })
    await insertMessage(db, {
      id: 'msg_sched',
      status: 'scheduled',
      scheduledAt: NOW + HOUR,
      nextAttemptAt: NOW + HOUR,
      createdAt: NOW - 4000,
    })
    await insertMessage(db, {
      id: 'msg_queued',
      status: 'queued',
      createdAt: NOW - 3000,
      to: ['bob@beta.io'],
    })
    await insertMessage(db, {
      id: 'msg_sending',
      status: 'sending',
      leaseToken: 'l',
      leaseExpiresAt: NOW + MINUTE,
      createdAt: NOW - 2000,
    })
    await insertMessage(db, {
      id: 'msg_sent',
      status: 'sent',
      providerId: 're_1',
      sentAt: NOW - 1000,
      createdAt: NOW - 1000,
      subject: 'Quarterly numbers',
    })
    await insertMessage(db, {
      id: 'msg_failed',
      status: 'failed',
      failureClass: 'invalid',
      failedAt: NOW,
      kind: 'reply',
    })
  })

  async function ids(query: string): Promise<string[]> {
    const response = await api.get(`/api/mail/messages${query}`)
    expect(response.status).toBe(200)
    return (response.body?.data as TMessageSummary[]).map((message) => message.id)
  }

  it('lists each box', async () => {
    expect(await ids('?box=drafts')).toEqual(['msg_draft'])
    expect(await ids('?box=scheduled')).toEqual(['msg_sched'])
    expect((await ids('?box=outbox')).sort()).toEqual(['msg_queued', 'msg_sending'])
    expect(await ids('?box=sent')).toEqual(['msg_sent'])
    expect(await ids('?box=failed')).toEqual(['msg_failed'])
    expect(await ids('?box=canceled')).toEqual([])
    expect(await ids('')).toHaveLength(6)
  })

  it('sorts by a whitelisted column, filters by kind and searches subject and recipients', async () => {
    expect(await ids('?sort=created_at&order=asc')).toEqual([
      'msg_draft',
      'msg_sched',
      'msg_queued',
      'msg_sending',
      'msg_sent',
      'msg_failed',
    ])
    expect(await ids('?kind=reply')).toEqual(['msg_failed'])
    expect(await ids('?q=quarterly')).toEqual(['msg_sent'])
    expect(await ids('?q=beta.io')).toEqual(['msg_queued'])
    expect(await ids('?q=100%25')).toEqual([])
    const bad = await api.get('/api/mail/messages?sort=subject')
    expect(bad.status).toBe(400)
    expect((await api.get('/api/mail/messages?box=spam')).status).toBe(400)
  })

  it('paginates with the Rust meta', async () => {
    const response = await api.get('/api/mail/messages?per_page=4&page=2&sort=created_at&order=asc')
    expect(response.body?.pagination).toEqual({ page: 2, per_page: 4, total: 6, total_pages: 2 })
    expect((response.body?.data as TMessageSummary[]).map((m) => m.id)).toEqual([
      'msg_sent',
      'msg_failed',
    ])
  })
})

describe('send now and schedule', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('sends inside the request with bare, deduplicated recipients', async () => {
    api = await apiClient()
    const draft = await createDraft()
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(200)
    const sent = response.body as unknown as TSendResult
    expect(sent.dispatch).toEqual({ state: 'sent', detail: null })
    expect(sent.message).toMatchObject({
      status: 'sent',
      to: ['jane@acme.ai'],
      cc: ['bob@acme.ai'],
      provider_id: 're_000001',
      attempts: 1,
      version: 3,
    })
    expect(api.h.mailer.calls).toHaveLength(1)
    expect(api.h.mailer.calls[0].idempotencyKey).toBe(`${draft.id}:g1`)
    expect(api.h.mailer.calls[0].email.from).toBe('Weaveward Sales <sales@weaveward.com>')
    expect(await auditActions(db)).toEqual(['mail.sent'])
  })

  it('schedules a later send, which the tick then delivers', async () => {
    api = await apiClient()
    const draft = await createDraft()
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, {
      version: 1,
      scheduled_at: '2026-10-25T17:00:00+07:00',
    })
    expect(response.status).toBe(200)
    const scheduled = response.body as unknown as TSendResult
    expect(scheduled.dispatch).toEqual({ state: 'scheduled', detail: null })
    expect(scheduled.message).toMatchObject({
      status: 'scheduled',
      scheduled_at: iso(Date.UTC(2026, 9, 25, 10)),
      next_attempt_at: iso(Date.UTC(2026, 9, 25, 10)),
      to: ['jane@acme.ai'],
      version: 2,
    })
    expect(api.h.mailer.calls).toEqual([])
    expect(await auditActions(db)).toEqual(['mail.scheduled'])

    api.h.clock.set(Date.UTC(2026, 9, 25, 9, 59))
    expect((await runMailTick(api.h.deps())).steps.dispatch).toMatchObject({ claimed: 0 })
    api.h.clock.set(Date.UTC(2026, 9, 25, 10, 0, 30))
    expect((await runMailTick(api.h.deps())).steps.dispatch).toMatchObject({ claimed: 1, sent: 1 })
    expect((await messageRow(db, draft.id)).status).toBe('sent')
  })

  it('treats a time within 30 s as now and refuses times without an offset or out of range', async () => {
    api = await apiClient()
    const draft = await createDraft()
    for (const scheduled_at of [
      '2026-10-25T10:00:00',
      '2026-10-25T08:00:00Z',
      '2027-03-01T00:00:00Z',
    ]) {
      const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, {
        version: 1,
        scheduled_at,
      })
      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({ code: 'validation_failed' })
    }
    const soon = await api.send('POST', `/api/mail/messages/${draft.id}/send`, {
      version: 1,
      scheduled_at: iso(NOW + 20_000),
    })
    expect((soon.body as unknown as TSendResult).dispatch.state).toBe('sent')
  })

  it('sends a scheduled message now, but does not reschedule it', async () => {
    api = await apiClient()
    const draft = await createDraft()
    await api.send('POST', `/api/mail/messages/${draft.id}/send`, {
      version: 1,
      scheduled_at: iso(NOW + HOUR),
    })
    const again = await api.send('POST', `/api/mail/messages/${draft.id}/send`, {
      version: 2,
      scheduled_at: iso(NOW + 2 * HOUR),
    })
    expect(again.status).toBe(409)
    expect(again.body).toMatchObject({ details: { reason: 'already_scheduled' } })
    const now = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 2 })
    expect((now.body as unknown as TSendResult).dispatch.state).toBe('sent')
  })

  it('validates the whole message on send', async () => {
    api = await apiClient()
    const draft = await createDraft({
      from_address: 'postmaster@weaveward.com',
      to: ['ok@acme.ai', 'broken'],
      subject: '  ',
      body_text: '',
      reply_to: 'nope',
    })
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({ code: 'validation_failed' })
    const fields = (response.body?.details as { fields: Record<string, string> }).fields
    expect(Object.keys(fields).sort()).toEqual([
      'body_text',
      'from_address',
      'reply_to',
      'subject',
      'to.1',
    ])
    expect((await messageRow(db, draft.id)).status).toBe('draft')
  })

  it('caps one message at 10 recipients across to, cc and bcc', async () => {
    api = await apiClient()
    const recipients = Array.from({ length: 11 }, (_, i) => `person${i}@acme.ai`)
    const draft = await createDraft({
      ...VALID_DRAFT,
      to: recipients.slice(0, 6),
      cc: recipients.slice(6, 9),
      bcc: recipients.slice(9),
    })
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({
      details: { fields: { to: expect.stringContaining('at most 10') } },
    })
  })

  it('limits attachments to 10 MiB in total', async () => {
    api = await apiClient()
    await insertAttachment(db, env.FILES, { id: 'att_a', sizeBytes: 5 * 1024 * 1024 })
    await insertAttachment(db, env.FILES, { id: 'att_b', sizeBytes: 5 * 1024 * 1024 + 1 })
    const draft = await createDraft({ ...VALID_DRAFT, attachment_ids: ['att_a', 'att_b'] })
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({
      details: { fields: { attachment_ids: expect.any(String) } },
    })
  })

  it('refuses suppressed recipients', async () => {
    api = await apiClient()
    await db
      .prepare(
        "INSERT INTO suppressions (address, reason, created_at) VALUES ('bob@acme.ai', 'bounce', ?1)",
      )
      .bind(NOW)
      .run()
    const draft = await createDraft()
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(400)
    expect(response.body).toMatchObject({
      code: 'suppressed_recipient',
      details: { addresses: ['bob@acme.ai'] },
    })
  })

  it('answers 409 when the daily cap has no room, leaving the draft unchanged', async () => {
    api = await apiClient()
    await setCap(db, 2)
    await insertMessage(db, {
      id: 'msg_earlier',
      status: 'sent',
      providerId: 're_0',
      sentAt: NOW,
      capDay: TODAY,
    })
    const draft = await createDraft()
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(409)
    expect(response.body).toMatchObject({
      code: 'daily_cap_reached',
      details: {
        sent_today: 1,
        daily_cap: 2,
        resets_at: '2026-10-26T00:00:00.000Z',
        current_version: 1,
      },
    })
    expect(await messageRow(db, draft.id)).toMatchObject({ status: 'draft', version: 1 })
    expect(api.h.mailer.calls).toEqual([])
  })

  it('answers 503 without a Resend key but still schedules', async () => {
    api = await apiClient({ workerEnv: { ...env, MAILER: 'resend', RESEND_API_KEY: '' } })
    const draft = await createDraft()
    const now = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(now.status).toBe(503)
    expect(now.body).toMatchObject({ code: 'not_configured' })
    const later = await api.send('POST', `/api/mail/messages/${draft.id}/send`, {
      version: 1,
      scheduled_at: iso(NOW + HOUR),
    })
    expect(later.status).toBe(200)
  })

  it('queues behind a provider pause', async () => {
    api = await apiClient()
    await setPause(db, NOW + 2 * HOUR, 'quota_exhausted')
    const draft = await createDraft()
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    const queued = response.body as unknown as TSendResult
    expect(queued.dispatch).toEqual({
      state: 'queued',
      detail: `Resend quota exhausted; sending resumes at ${iso(NOW + 2 * HOUR)}`,
    })
    expect(queued.message).toMatchObject({ status: 'queued', next_attempt_at: iso(NOW + 2 * HOUR) })
    expect(api.h.mailer.calls).toEqual([])
  })

  it('reports an unknown outcome as queued with the retry time', async () => {
    api = await apiClient({ script: [unknownOutcome('timeout')] })
    const draft = await createDraft()
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(200)
    expect((response.body as unknown as TSendResult).dispatch).toEqual({
      state: 'queued',
      detail: `Resend did not confirm the send (outcome unknown: timeout); it will be retried automatically at ${iso(NOW + 30_000)}`,
    })
  })

  it('reports a definite rejection as failed with a 200', async () => {
    api = await apiClient({
      script: [
        rejected('invalid', 422, { message: 'Resend responded 422 Unprocessable Entity: bad' }),
      ],
    })
    const draft = await createDraft()
    const response = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      dispatch: { state: 'failed', detail: 'Resend responded 422 Unprocessable Entity: bad' },
      message: { status: 'failed', failure_class: 'invalid' },
    })
  })

  it('sends a draft once when two sends race on the same version', async () => {
    api = await apiClient()
    const draft = await createDraft()
    const results = await Promise.all([
      api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 }),
      api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual([200, 409])
    expect(api.h.mailer.calls).toHaveLength(1)
    expect((await messageRow(db, draft.id)).status).toBe('sent')
  })

  it('checks state and version before anything else', async () => {
    api = await apiClient()
    const draft = await createDraft()
    const stale = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 7 })
    expect(stale.body).toMatchObject({ code: 'version_conflict', details: { current_version: 1 } })
    await insertMessage(db, { id: 'msg_out', kind: 'outreach', status: 'draft', ycSlug: 'acme' })
    expect(
      (await api.send('POST', '/api/mail/messages/msg_out/send', { version: 1 })).body,
    ).toMatchObject({
      code: 'invalid_state',
      details: { reason: 'not_sendable' },
    })
    expect(
      (await api.send('POST', '/api/mail/messages/msg_none/send', { version: 1 })).status,
    ).toBe(404)
  })
})

describe('cancel and retry', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('cancels a scheduled message and audits it', async () => {
    await insertMessage(db, {
      id: 'msg_s',
      status: 'scheduled',
      scheduledAt: NOW + HOUR,
      nextAttemptAt: NOW + HOUR,
    })
    const response = await api.send('POST', '/api/mail/messages/msg_s/cancel', {})
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({
      status: 'canceled',
      canceled_at: iso(NOW),
      next_attempt_at: null,
    })
    expect(await auditActions(db)).toEqual(['mail.canceled'])
    expect((await api.send('POST', '/api/mail/messages/msg_s/cancel', {})).status).toBe(409)
  })

  it('moves an unreserved message back to draft, never one that may have been sent', async () => {
    await insertMessage(db, {
      id: 'msg_s',
      status: 'scheduled',
      scheduledAt: NOW + HOUR,
      nextAttemptAt: NOW + HOUR,
    })
    const back = await api.send('POST', '/api/mail/messages/msg_s/cancel', { to_draft: true })
    expect(back.body).toMatchObject({
      status: 'draft',
      scheduled_at: null,
      next_attempt_at: null,
      version: 2,
    })

    await insertMessage(db, {
      id: 'msg_q',
      status: 'queued',
      capDay: TODAY,
      attempts: 1,
      firstUsedAt: NOW - MINUTE,
    })
    const refused = await api.send('POST', '/api/mail/messages/msg_q/cancel', { to_draft: true })
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({
      code: 'invalid_state',
      details: { reason: 'may_have_been_sent' },
    })
    expect((await messageRow(db, 'msg_q')).status).toBe('queued')
  })

  it('gives a queued retry that goes back to draft a fresh set of attempts', async () => {
    // Five config rejections: each counted an attempt, moved to a new key and gave the slot back.
    await insertMessage(db, {
      id: 'msg_cfg',
      status: 'queued',
      attempts: 5,
      generation: 6,
      failureClass: 'config',
      errorCode: 'validation_error',
      nextAttemptAt: NOW + 30 * MINUTE,
    })
    const back = await api.send('POST', '/api/mail/messages/msg_cfg/cancel', { to_draft: true })
    expect(back.body).toMatchObject({ status: 'draft', attempts: 0, max_attempts: 6 })
    expect(await messageRow(db, 'msg_cfg')).toMatchObject({
      idem_generation: 6,
      failure_class: null,
    })
  })

  async function failed(id: string, seed: Partial<MessageSeed>) {
    await insertMessage(db, { id, status: 'failed', failedAt: NOW - HOUR, attempts: 2, ...seed })
  }

  it('retries with the generation rules of 7.4', async () => {
    await failed('msg_invalid', {
      failureClass: 'invalid',
      errorCode: 'validation_error',
      generation: 2,
      firstUsedAt: NOW - HOUR,
    })
    await failed('msg_unknown', {
      failureClass: 'unknown',
      errorCode: 'attempts_exhausted',
      generation: 1,
      firstUsedAt: NOW - HOUR,
      capDay: TODAY,
    })
    await failed('msg_expired', {
      failureClass: 'expired',
      errorCode: 'unknown_outcome_expired',
      generation: 1,
      firstUsedAt: NOW - 24 * HOUR,
      capDay: '2026-10-24',
    })
    await failed('msg_conflict', {
      failureClass: 'conflict',
      errorCode: 'invalid_idempotent_request',
      generation: 3,
      firstUsedAt: NOW - HOUR,
      capDay: TODAY,
    })

    for (const id of ['msg_invalid', 'msg_unknown', 'msg_expired', 'msg_conflict']) {
      const response = await api.send('POST', `/api/mail/messages/${id}/retry`, {})
      expect(response.status).toBe(200)
      expect(response.body).toMatchObject({
        status: 'queued',
        next_attempt_at: iso(NOW),
        failed_at: null,
        max_attempts: 8,
      })
    }
    expect(await messageRow(db, 'msg_invalid')).toMatchObject({
      idem_generation: 2,
      idem_first_used_at: null,
    })
    expect(await messageRow(db, 'msg_unknown')).toMatchObject({
      idem_generation: 1,
      idem_first_used_at: NOW - HOUR,
      cap_day: TODAY,
    })
    expect(await messageRow(db, 'msg_expired')).toMatchObject({
      idem_generation: 2,
      idem_first_used_at: null,
      cap_day: null,
    })
    expect(await messageRow(db, 'msg_conflict')).toMatchObject({
      idem_generation: 4,
      idem_first_used_at: null,
      cap_day: null,
    })
    expect(await auditActions(db)).toEqual([
      'mail.retried',
      'mail.retried',
      'mail.retried',
      'mail.retried',
    ])
    const { results } = await db
      .prepare("SELECT subject_id, summary FROM audit_log WHERE summary LIKE '%duplicate%'")
      .run<{ subject_id: string; summary: string }>()
    expect(results.map((row) => row.subject_id).sort()).toEqual(['msg_conflict', 'msg_expired'])
  })

  it('gives a retry with a new key its own reservation, so the kill switch stops it', async () => {
    await failed('msg_old', {
      failureClass: 'expired',
      errorCode: 'unknown_outcome_expired',
      generation: 1,
      firstUsedAt: NOW - 25 * HOUR,
      capDay: '2026-10-24',
    })
    expect((await api.send('POST', '/api/mail/messages/msg_old/retry', {})).status).toBe(200)
    expect(await messageRow(db, 'msg_old')).toMatchObject({
      status: 'queued',
      idem_generation: 2,
      cap_day: null,
    })

    await setCap(db, 0)
    expect((await runMailTick(api.h.deps())).steps.dispatch).toMatchObject({ claimed: 0 })
    expect(api.h.mailer.calls).toEqual([])

    await setCap(db, null)
    expect((await runMailTick(api.h.deps())).steps.dispatch).toMatchObject({ sent: 1 })
    expect(api.h.mailer.calls.map((call) => call.idempotencyKey)).toEqual(['msg_old:g2'])
    expect(await messageRow(db, 'msg_old')).toMatchObject({ status: 'sent', cap_day: TODAY })
  })

  it('keeps the key of a pre-check failure but forgets its unused first-use stamp', async () => {
    // A sender check failed after batch 1 stamped the key and reserved, then gave the slot back.
    await failed('msg_pre', {
      failureClass: 'invalid',
      errorCode: 'sender_not_allowed',
      generation: 1,
      firstUsedAt: NOW - 30 * HOUR,
    })
    expect((await api.send('POST', '/api/mail/messages/msg_pre/retry', {})).status).toBe(200)
    expect(await messageRow(db, 'msg_pre')).toMatchObject({
      idem_generation: 1,
      idem_first_used_at: null,
    })
    // Without the reset the 23 h guard would fail it as an unconfirmed send.
    expect((await runMailTick(api.h.deps())).steps.dispatch).toMatchObject({ sent: 1 })
    expect(api.h.mailer.calls.map((call) => call.idempotencyKey)).toEqual(['msg_pre:g1'])
  })

  it('refuses to retry suppressed or non-failed messages', async () => {
    await failed('msg_sup', { failureClass: 'suppressed', errorCode: 'suppressed_recipient' })
    const suppressed = await api.send('POST', '/api/mail/messages/msg_sup/retry', {})
    expect(suppressed.status).toBe(409)
    expect(suppressed.body).toMatchObject({ details: { reason: 'suppressed' } })
    await insertMessage(db, { id: 'msg_q' })
    expect((await api.send('POST', '/api/mail/messages/msg_q/retry', {})).status).toBe(409)
  })
})
