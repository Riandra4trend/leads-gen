import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { seedUser } from '../support/auth'
import { resetDb } from '../support/db'
import { rejected, type FakeMailerStep } from '../support/fake-mailer'
import { apiClient } from './api'
import {
  auditActions,
  claimForTest,
  harness,
  insertMessage,
  messageRow,
  NOW,
  requestBudget,
  type MessageSeed,
} from './helpers'

const db = env.DB

async function dispatch(seed: MessageSeed, script: FakeMailerStep[] = []) {
  const h = harness({ script })
  await insertMessage(db, seed)
  await claimForTest(db, seed.id, 'lease_1')
  const deps = h.deps()
  return deps.pipeline.dispatchClaimed(seed.id, 'lease_1', requestBudget(deps))
}

async function campaignWithRecipient() {
  await db
    .prepare(
      `INSERT INTO campaigns (id, name, status, launched_at, created_at, updated_at)
       VALUES ('cmp_1', 'Launch', 'running', ?1, ?1, ?1)`,
    )
    .bind(NOW)
    .run()
  await db
    .prepare(
      `INSERT INTO campaign_recipients (id, campaign_id, position, email, status, created_at, updated_at)
       VALUES ('rcp_1', 'cmp_1', 0, 'jane@acme.ai', 'pending', ?1, ?1)`,
    )
    .bind(NOW)
    .run()
  await insertMessage(db, {
    id: 'msg_c',
    kind: 'campaign',
    priority: 10,
    campaignId: 'cmp_1',
    campaignRecipientId: 'rcp_1',
  })
  await db
    .prepare(
      "UPDATE campaign_recipients SET status = 'queued', message_id = 'msg_c' WHERE id = 'rcp_1'",
    )
    .run()
}

async function recipient() {
  return db
    .prepare('SELECT status, skip_reason, last_error FROM campaign_recipients WHERE id = ?1')
    .bind('rcp_1')
    .first<{ status: string; skip_reason: string | null; last_error: string | null }>()
}

describe('mail kind hooks (7.6)', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('reply: marks the inbound mail replied and audits the send', async () => {
    await db
      .prepare(
        `INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, thread_key, raw_size,
           parse_status, forward_status)
         VALUES ('inb_1', ?1, 'jane@acme.ai', 'sales@weaveward.com', '<a@acme.ai>', 10, 'parsed', 'forwarded')`,
      )
      .bind(NOW - 1000)
      .run()
    await dispatch({
      id: 'msg_r',
      kind: 'reply',
      replyToInboundId: 'inb_1',
      threadKey: '<a@acme.ai>',
    })
    const inbound = await db
      .prepare('SELECT replied_at FROM inbound_messages WHERE id = ?1')
      .bind('inb_1')
      .first<{ replied_at: number | null }>()
    expect(inbound?.replied_at).toBe(NOW)
    expect(await auditActions(db)).toEqual(['mail.sent'])
  })

  it('test: stamps the campaign and audits a test send, or audits a failure', async () => {
    await db
      .prepare(
        `INSERT INTO campaigns (id, name, status, created_at, updated_at) VALUES ('cmp_t', 'Draft', 'draft', ?1, ?1)`,
      )
      .bind(NOW)
      .run()
    await dispatch({
      id: 'msg_t',
      kind: 'test',
      priority: 70,
      maxAttempts: 4,
      campaignId: 'cmp_t',
      subject: '[Test] Hi',
    })
    const campaign = await db
      .prepare('SELECT test_sent_at FROM campaigns WHERE id = ?1')
      .bind('cmp_t')
      .first<{ test_sent_at: number | null }>()
    expect(campaign?.test_sent_at).toBe(NOW)
    const audit = await db
      .prepare('SELECT action, subject_type, subject_id FROM audit_log')
      .first<{ action: string; subject_type: string; subject_id: string }>()
    expect(audit).toEqual({
      action: 'campaign.test_sent',
      subject_type: 'campaign',
      subject_id: 'cmp_t',
    })

    await dispatch({ id: 'msg_t2', kind: 'test', campaignId: 'cmp_t' }, [rejected('invalid', 422)])
    expect(await auditActions(db)).toEqual(['campaign.test_sent', 'mail.failed'])
  })

  it('campaign: the recipient mirrors its message without per-send audits', async () => {
    await campaignWithRecipient()
    const h = harness()
    await claimForTest(db, 'msg_c', 'lease_c')
    await h.deps().pipeline.dispatchClaimed('msg_c', 'lease_c', requestBudget(h.deps()))
    expect(await recipient()).toEqual({ status: 'sent', skip_reason: null, last_error: null })
    expect(await auditActions(db)).toEqual([])
  })

  it('campaign: a terminal failure fails the recipient, a suppression skips it', async () => {
    await campaignWithRecipient()
    const h = harness({
      script: [rejected('invalid', 422, { message: 'Resend responded 422: bad' })],
    })
    await claimForTest(db, 'msg_c', 'lease_c')
    await h.deps().pipeline.dispatchClaimed('msg_c', 'lease_c', requestBudget(h.deps()))
    expect(await recipient()).toEqual({
      status: 'failed',
      skip_reason: null,
      last_error: 'Resend responded 422: bad',
    })

    await resetDb(db)
    await campaignWithRecipient()
    await db
      .prepare(
        "INSERT INTO suppressions (address, reason, created_at) VALUES ('jane@acme.ai', 'complaint', ?1)",
      )
      .bind(NOW)
      .run()
    await claimForTest(db, 'msg_c', 'lease_c')
    await h.deps().pipeline.dispatchClaimed('msg_c', 'lease_c', requestBudget(h.deps()))
    expect(await recipient()).toEqual({
      status: 'skipped',
      skip_reason: 'suppressed',
      last_error: null,
    })
  })

  it('compose: names the creator in the sent summary, falling back to the email', async () => {
    const named = await seedUser(db, {
      email: 'riandra@weaveward.com',
      name: '  Riandra  ',
      now: NOW,
    })
    const unnamed = await seedUser(db, { email: 'alif@weaveward.com', name: '   ', now: NOW })
    await dispatch({ id: 'msg_named', subject: 'Pricing', createdBy: named.id })
    await dispatch({ id: 'msg_unnamed', subject: 'Pricing', createdBy: unnamed.id })
    await dispatch({ id: 'msg_system', subject: 'Pricing', createdBy: null })
    const { results } = await db
      .prepare("SELECT actor_type, summary FROM audit_log WHERE action = 'mail.sent' ORDER BY id")
      .all<{ actor_type: string; summary: string }>()
    expect(results).toEqual([
      {
        actor_type: 'user',
        summary: 'Riandra sent "Pricing" to jane@acme.ai from sales@weaveward.com',
      },
      {
        actor_type: 'user',
        summary: 'alif@weaveward.com sent "Pricing" to jane@acme.ai from sales@weaveward.com',
      },
      {
        actor_type: 'system',
        summary: 'The scheduler sent "Pricing" to jane@acme.ai from sales@weaveward.com',
      },
    ])
  })

  it('campaign and compose: cancel runs the hooks in the same batch', async () => {
    await campaignWithRecipient()
    await insertMessage(db, { id: 'msg_q', subject: 'Later' })
    const api = await apiClient()
    expect((await api.send('POST', '/api/mail/messages/msg_c/cancel', {})).status).toBe(200)
    expect(await recipient()).toMatchObject({ status: 'canceled' })
    expect((await api.send('POST', '/api/mail/messages/msg_q/cancel', {})).status).toBe(200)
    const audit = await db
      .prepare('SELECT action, actor_user_id, summary FROM audit_log')
      .all<{ action: string; actor_user_id: string; summary: string }>()
    expect(audit.results).toEqual([
      {
        action: 'mail.canceled',
        actor_user_id: api.user.id,
        summary: 'Riandra Diva canceled "Later" to jane@acme.ai',
      },
    ])
    expect((await messageRow(db, 'msg_q')).status).toBe('canceled')
  })
})
