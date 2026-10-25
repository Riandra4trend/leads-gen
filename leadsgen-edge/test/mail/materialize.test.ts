import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { bounceBrakeFires } from '../../src/mail/materialize'
import { RESEND_EMAILS_URL } from '../../src/mail/resend'
import { countingDb } from '../support/counting-db'
import { resetDb } from '../support/db'
import { fakeFetch } from '../support/fake-fetch'
import { fakeLeadsInfo } from '../support/fake-leads-info'
import { sequentialIds } from '../support/ids'
import { makeWorker, testEnv } from '../support/worker'
import { fixedClock } from '../support/clock'
import {
  campaignMessages,
  campaignRow,
  insertCampaign,
  insertRecipients,
  interceptDb,
  recipientRows,
} from './campaign-helpers'
import {
  auditActions,
  harness,
  insertAttachment,
  insertMessage,
  NOW,
  runMailTick,
  setCap,
  setPause,
  TODAY,
  type Harness,
} from './helpers'

const db = env.DB

function recipients(count: number, domain = 'acme.ai') {
  return Array.from({ length: count }, (_, i) => ({
    email: `r${i + 1}@${domain}`,
    name: `Person ${i + 1}`,
    variables: { company: `Company ${i + 1}` },
  }))
}

async function sentCampaignMessages(campaignId: string, accepted: number, bounced: number) {
  for (let i = 0; i < accepted; i++) {
    await insertMessage(db, {
      id: `msg_${campaignId}_${i}`,
      kind: 'campaign',
      status: 'sent',
      providerId: `re_${campaignId}_${i}`,
      sentAt: NOW - 60_000,
      campaignId,
      campaignRecipientId: `rcp_${campaignId}_old_${i}`,
      capDay: '2026-10-24',
    })
  }
  await db
    .prepare(
      `UPDATE messages SET delivery_status = 'bounced' WHERE id IN
         (SELECT id FROM messages WHERE campaign_id = ?1 AND status = 'sent' ORDER BY id LIMIT ?2)`,
    )
    .bind(campaignId, bounced)
    .run()
}

async function auditSummaries(action: string): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT summary FROM audit_log WHERE action = ?1 ORDER BY id')
    .bind(action)
    .run<{ summary: string }>()
  return results.map((row) => row.summary)
}

describe('campaign materialization (7.8)', () => {
  let h: Harness

  beforeEach(async () => {
    await resetDb(db)
    h = harness()
  })

  it('queues at most throttle_per_minute recipients per tick and the dispatcher sends them at once', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_deck' })
    await insertCampaign(db, { id: 'cmp_1', throttle: 2, createdBy: null })
    await db
      .prepare(
        "INSERT INTO campaign_attachments (campaign_id, attachment_id, position) VALUES ('cmp_1', 'att_deck', 0)",
      )
      .run()
    await insertRecipients(db, 'cmp_1', recipients(5))

    const first = await runMailTick(h.deps())
    expect(first.steps.campaigns).toMatchObject({ running: 1, materialized: 2, completed: 0 })
    expect(first.steps.dispatch).toMatchObject({ claimed: 2, sent: 2 })
    const messages = await campaignMessages(db, 'cmp_1')
    expect(messages).toHaveLength(2)
    expect(messages[0]).toMatchObject({
      kind: 'campaign',
      status: 'sent',
      priority: 10,
      max_attempts: 6,
      to_json: '["r1@acme.ai"]',
      subject: 'Hello Person',
      body_text: 'Hi Person, a note for Company 1.\n\n--\nReply "unsubscribe" to opt out.',
      headers_json: '{"List-Unsubscribe":"<mailto:sales@weaveward.com?subject=unsubscribe>"}',
    })
    expect(h.mailer.calls[0].email.attachments).toEqual([
      { filename: 'att_deck.pdf', contentBase64: 'JVBERg==' },
    ])
    expect((await recipientRows(db, 'cmp_1')).map((row) => row.status)).toEqual([
      'sent',
      'sent',
      'pending',
      'pending',
      'pending',
    ])

    await runMailTick(h.deps())
    await runMailTick(h.deps())
    expect((await recipientRows(db, 'cmp_1')).every((row) => row.status === 'sent')).toBe(true)
    expect((await campaignRow(db, 'cmp_1')).status).toBe('running')
    const last = await runMailTick(h.deps())
    expect(last.steps.campaigns).toMatchObject({ materialized: 0, completed: 1 })
    expect(await campaignRow(db, 'cmp_1')).toMatchObject({ status: 'completed', completed_at: NOW })
    expect(await auditSummaries('campaign.completed')).toEqual(['Campaign "Launch week" completed'])
    // Another tick in the same millisecond must not record the completion twice.
    await runMailTick(h.deps())
    expect(await auditSummaries('campaign.completed')).toHaveLength(1)
  })

  it('counts messages still in flight against the throttle', async () => {
    await insertCampaign(db, { id: 'cmp_1', throttle: 2 })
    await insertMessage(db, {
      id: 'msg_wait',
      kind: 'campaign',
      status: 'queued',
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_q',
      nextAttemptAt: NOW + 3_600_000,
    })
    await insertRecipients(db, 'cmp_1', [
      { id: 'rcp_q', email: 'queued@acme.ai', status: 'queued', messageId: 'msg_wait' },
      ...recipients(3),
    ])
    const summary = await runMailTick(h.deps())
    expect(summary.steps.campaigns).toMatchObject({ materialized: 1 })
  })

  it('stays within the remaining daily cap, unreserved due mail included', async () => {
    await setCap(db, 4)
    await insertMessage(db, {
      id: 'msg_old',
      status: 'sent',
      providerId: 're_x',
      sentAt: NOW,
      capDay: TODAY,
    })
    await insertMessage(db, { id: 'msg_due', status: 'queued', to: ['a@x.io', 'b@x.io'] })
    await insertCampaign(db, { id: 'cmp_1', throttle: 5 })
    await insertRecipients(db, 'cmp_1', recipients(10))

    const summary = await runMailTick(h.deps())
    expect(summary.steps.campaigns).toMatchObject({ materialized: 1 })
    expect(summary.steps.dispatch).toMatchObject({ sent: 2 })
    const again = await runMailTick(h.deps())
    expect(again.steps.campaigns).toMatchObject({ materialized: 0 })
    expect((await campaignMessages(db, 'cmp_1')).map((m) => m.status)).toEqual(['sent'])
  })

  it('stays within the per-tick send limit across campaigns, least recently served first', async () => {
    await insertCampaign(db, { id: 'cmp_new', throttle: 5, lastMaterializedAt: NOW - 1000 })
    await insertCampaign(db, { id: 'cmp_old', throttle: 5, lastMaterializedAt: null })
    await insertRecipients(db, 'cmp_new', recipients(5, 'new.io'))
    await insertRecipients(db, 'cmp_old', recipients(5, 'old.io'))
    const summary = await runMailTick(h.deps())
    expect(summary.steps.campaigns).toMatchObject({ running: 2, materialized: 5 })
    expect(await campaignMessages(db, 'cmp_old')).toHaveLength(5)
    expect(await campaignMessages(db, 'cmp_new')).toHaveLength(0)
  })

  it('skips suppressed recipients, by address or by domain', async () => {
    await db.batch([
      db.prepare(
        "INSERT INTO suppressions (address, reason, created_at) VALUES ('r1@acme.ai', 'bounce', 1)",
      ),
      db.prepare(
        "INSERT INTO suppressions (address, reason, created_at) VALUES ('@blocked.io', 'manual', 1)",
      ),
    ])
    await insertCampaign(db, { id: 'cmp_1', throttle: 3 })
    await insertRecipients(db, 'cmp_1', [
      ...recipients(1),
      { email: 'x@blocked.io' },
      { email: 'ok@acme.ai', variables: { company: 'Fine' } },
    ])
    const summary = await runMailTick(h.deps())
    expect(summary.steps.campaigns).toMatchObject({ materialized: 1, skipped: 2 })
    expect((await recipientRows(db, 'cmp_1')).map((row) => [row.status, row.skip_reason])).toEqual([
      ['skipped', 'suppressed'],
      ['skipped', 'suppressed'],
      ['sent', null],
    ])
  })

  it('turns the batch into a no-op when a pause commits between the read and the insert', async () => {
    await insertCampaign(db, { id: 'cmp_1', throttle: 2 })
    await insertRecipients(db, 'cmp_1', recipients(2))
    let fired = false
    const racing = interceptDb(db, async (sql) => {
      if (fired || !sql.some((text) => text.includes("SELECT ?1, 'campaign', 'queued'"))) return
      fired = true
      await db
        .prepare(
          "UPDATE campaigns SET status = 'paused', paused_reason = 'user' WHERE id = 'cmp_1'",
        )
        .run()
    })
    const summary = await runMailTick(h.deps(testEnv({ DB: racing })))
    expect(fired).toBe(true)
    expect(summary.steps.campaigns).toMatchObject({ materialized: 0 })
    expect(await campaignMessages(db, 'cmp_1')).toEqual([])
    expect((await recipientRows(db, 'cmp_1')).map((row) => row.status)).toEqual([
      'pending',
      'pending',
    ])
    expect(h.mailer.calls).toHaveLength(0)
  })

  it('leaves nothing queued when a cancel commits between the read and the insert', async () => {
    await insertCampaign(db, { id: 'cmp_1', throttle: 2 })
    await insertRecipients(db, 'cmp_1', recipients(3))
    let fired = false
    const racing = interceptDb(db, async (sql) => {
      if (fired || !sql.some((text) => text.includes("SELECT ?1, 'campaign', 'queued'"))) return
      fired = true
      await db.batch([
        db
          .prepare("UPDATE campaigns SET status = 'canceled', canceled_at = ?1 WHERE id = 'cmp_1'")
          .bind(NOW),
        db.prepare(
          "UPDATE campaign_recipients SET status = 'canceled' WHERE campaign_id = 'cmp_1' AND status = 'pending'",
        ),
      ])
    })
    await runMailTick(h.deps(testEnv({ DB: racing })))
    expect(fired).toBe(true)
    expect(await campaignMessages(db, 'cmp_1')).toEqual([])
    expect((await recipientRows(db, 'cmp_1')).every((row) => row.status === 'canceled')).toBe(true)
  })

  it('does not complete while a campaign message is queued or sending', async () => {
    await insertCampaign(db, { id: 'cmp_1' })
    await insertMessage(db, {
      id: 'msg_retry',
      kind: 'campaign',
      status: 'queued',
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_1',
      nextAttemptAt: NOW + 600_000,
      attempts: 1,
    })
    await insertRecipients(db, 'cmp_1', [
      { id: 'rcp_1', email: 'a@acme.ai', status: 'queued', messageId: 'msg_retry' },
    ])
    expect((await runMailTick(h.deps())).steps.campaigns).toMatchObject({ completed: 0 })
    await db.batch([
      db.prepare(
        "UPDATE messages SET status = 'failed', failure_class = 'invalid', failed_at = 1, next_attempt_at = NULL",
      ),
      db.prepare("UPDATE campaign_recipients SET status = 'failed'"),
    ])
    expect((await runMailTick(h.deps())).steps.campaigns).toMatchObject({ completed: 1 })
  })

  it('fires the bounce brake at 1 bounce in 20 accepted, not at 0 or 1 in 19', async () => {
    await insertCampaign(db, { id: 'cmp_ok', name: 'Calm', throttle: 1 })
    await sentCampaignMessages('cmp_ok', 19, 1)
    await insertRecipients(db, 'cmp_ok', recipients(1))
    await insertCampaign(db, { id: 'cmp_bad', name: 'Noisy', throttle: 1 })
    await sentCampaignMessages('cmp_bad', 20, 1)
    await insertRecipients(db, 'cmp_bad', recipients(1, 'other.io'))

    const summary = await runMailTick(h.deps())
    expect(summary.steps.campaigns).toMatchObject({ auto_paused: 1, materialized: 1 })
    expect(await campaignRow(db, 'cmp_bad')).toMatchObject({
      status: 'paused',
      paused_reason: 'bounce_rate',
    })
    expect((await campaignRow(db, 'cmp_ok')).status).toBe('running')
    expect(await auditSummaries('campaign.auto_paused')).toEqual([
      'Campaign "Noisy" paused automatically: 1 of 20 accepted messages bounced (5%)',
    ])
    expect((await recipientRows(db, 'cmp_bad'))[0].status).toBe('pending')
  })

  it('activates due scheduled campaigns and leaves future ones alone', async () => {
    await insertCampaign(db, { id: 'cmp_due', status: 'scheduled', startAt: NOW - 1 })
    await insertCampaign(db, { id: 'cmp_later', status: 'scheduled', startAt: NOW + 60_000 })
    await insertRecipients(db, 'cmp_due', recipients(1))
    await insertRecipients(db, 'cmp_later', recipients(1, 'later.io'))
    const summary = await runMailTick(h.deps())
    expect(summary.steps.campaigns).toMatchObject({ activated: 1, materialized: 1 })
    expect((await campaignRow(db, 'cmp_due')).status).toBe('running')
    expect((await campaignRow(db, 'cmp_later')).status).toBe('scheduled')
  })

  it('queues nothing while mail is paused or the mailer is not configured', async () => {
    await insertCampaign(db, { id: 'cmp_1', throttle: 2 })
    await insertRecipients(db, 'cmp_1', recipients(2))
    await setPause(db, NOW + 60_000, 'quota_exhausted')
    expect((await runMailTick(h.deps())).steps.campaigns).toMatchObject({
      running: 1,
      materialized: 0,
    })
    await setPause(db, null, 'ok')
    const unconfigured = testEnv({ MAILER: 'resend', RESEND_API_KEY: '' })
    const resend = harness({ mailer: undefined })
    resend.overrides.mailer = undefined
    expect((await runMailTick(resend.deps(unconfigured))).steps.campaigns).toMatchObject({
      materialized: 0,
    })
    expect(await campaignMessages(db, 'cmp_1')).toEqual([])
    expect(await auditActions(db)).toEqual([])
  })
})

describe('bounce brake threshold (7.8)', () => {
  it.each([
    [19, 0, false],
    [19, 1, false],
    [20, 0, false],
    [20, 1, true],
    [100, 4, false],
    [100, 5, true],
  ])('%i accepted with %i bounced fires: %s', (accepted, bounced, fires) => {
    expect(bounceBrakeFires(accepted, bounced)).toBe(fires)
  })
})

describe('tick budget with campaigns', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('stays within 40 fetches and 40 D1 queries with three running campaigns and 20 due messages', async () => {
    for (const id of ['cmp_a', 'cmp_b', 'cmp_c']) {
      await insertCampaign(db, { id, throttle: 5 })
      await insertRecipients(db, id, recipients(5, `${id}.io`))
    }
    for (let i = 1; i <= 20; i++) {
      await insertMessage(db, { id: `msg_${String(i).padStart(2, '0')}`, nextAttemptAt: NOW })
    }
    let accepted = 0
    const fetcher = fakeFetch({
      [RESEND_EMAILS_URL]: () => {
        accepted += 1
        return { status: 200, body: JSON.stringify({ id: `re_${accepted}` }) }
      },
    })
    const counting = countingDb(db)
    const tickAt = Date.UTC(2026, 9, 25, 9, 1)
    const worker = makeWorker({
      clock: fixedClock(tickAt),
      fetch: fetcher,
      ids: sequentialIds(),
      random: () => 0,
      leads: () => fakeLeadsInfo(),
    })
    await worker.scheduled(tickAt, {
      ...env,
      DB: counting.db,
      MAILER: 'resend',
      RESEND_API_KEY: 're_test_placeholder',
    })
    expect(fetcher.calls.length).toBeLessThanOrEqual(40)
    expect(counting.count()).toBeLessThanOrEqual(40)
    const queued = await db
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE kind = 'campaign'")
      .first<{ n: number }>()
    expect(queued?.n).toBe(5)
    expect(fetcher.count(RESEND_EMAILS_URL)).toBe(5)
  })
})
