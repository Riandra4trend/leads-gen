import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { SendHookContext } from '../../src/contracts/mail'
import {
  claimDue,
  claimInlineStatement,
  finalizeSentStatement,
  revertInlineClaimStatement,
  sweepExpiredLeasesStatement,
} from '../../src/mail/claims'
import { mailSendHooks } from '../../src/mail/kind-hooks'
import { resetDb } from '../support/db'
import {
  auditActions,
  claimForTest,
  harness,
  insertMessage,
  messageRow,
  MINUTE,
  NOW,
  requestBudget,
  TODAY,
} from './helpers'

const db = env.DB

async function queuedMessages(count: number, nextAttemptAt = NOW) {
  for (let i = 1; i <= count; i++) {
    await insertMessage(db, { id: `msg_${String(i).padStart(3, '0')}`, nextAttemptAt })
  }
}

function claim(
  leaseToken: string,
  limit: number,
  options: { now?: number; capOpen?: boolean } = {},
) {
  return claimDue(db, {
    leaseToken,
    now: options.now ?? NOW,
    limit,
    capOpen: options.capOpen ?? true,
  })
}

describe('claim_due (7.3)', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('never hands the same message to two concurrent claims', async () => {
    await queuedMessages(10)
    const [a, b] = await Promise.all([claim('lease_a', 6), claim('lease_b', 6)])
    const idsA = a.results.map((row) => row.id)
    const idsB = b.results.map((row) => row.id)
    expect(idsA.length + idsB.length).toBe(10)
    expect(new Set([...idsA, ...idsB]).size).toBe(10)
    expect(idsA.filter((id) => idsB.includes(id))).toEqual([])
    const leases = await db
      .prepare(
        "SELECT lease_token, COUNT(*) AS n FROM messages WHERE status = 'sending' GROUP BY lease_token",
      )
      .all<{ lease_token: string; n: number }>()
    expect(leases.results.map((row) => row.n).sort()).toEqual([4, 6])
  })

  it('claims only due messages, by priority, and counts the attempt', async () => {
    await insertMessage(db, { id: 'msg_late', nextAttemptAt: NOW + MINUTE })
    await insertMessage(db, { id: 'msg_campaign_low', priority: 10, nextAttemptAt: NOW - 1000 })
    await insertMessage(db, { id: 'msg_reply', priority: 60 })
    await insertMessage(db, {
      id: 'msg_scheduled',
      status: 'scheduled',
      scheduledAt: NOW - 5000,
      nextAttemptAt: NOW - 5000,
    })
    const { results } = await claim('lease_a', 2)
    expect(results.map((row) => row.id).sort()).toEqual(['msg_reply', 'msg_scheduled'])
    expect(await messageRow(db, 'msg_reply')).toMatchObject({
      status: 'sending',
      attempts: 1,
      lease_token: 'lease_a',
    })
    expect(await messageRow(db, 'msg_late')).toMatchObject({ status: 'queued', attempts: 0 })
  })

  it('skips messages of a campaign that is not running', async () => {
    await db
      .prepare(
        `INSERT INTO campaigns (id, name, status, paused_reason, launched_at, created_at, updated_at)
         VALUES ('cmp_1', 'Blast', 'paused', 'user', ?1, ?1, ?1)`,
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
      id: 'msg_blast',
      kind: 'campaign',
      priority: 10,
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_1',
    })
    expect((await claim('lease_a', 5)).results).toEqual([])
    await db.prepare("UPDATE campaigns SET status = 'running', paused_reason = NULL").run()
    expect((await claim('lease_b', 5)).results.map((row) => row.id)).toEqual(['msg_blast'])
  })

  it('leaves only messages that already hold a reservation when the cap is closed', async () => {
    await insertMessage(db, { id: 'msg_new' })
    await insertMessage(db, {
      id: 'msg_retry',
      capDay: TODAY,
      attempts: 1,
      firstUsedAt: NOW - MINUTE,
    })
    const { results } = await claim('lease_a', 5, { capOpen: false })
    expect(results.map((row) => row.id)).toEqual(['msg_retry'])
  })
})

describe('inline claims', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('claims a draft only at the version the client read, and can be reverted', async () => {
    await insertMessage(db, { id: 'msg_d', status: 'draft', version: 3 })
    const stale = await claimInlineStatement(db, {
      id: 'msg_d',
      version: 2,
      leaseToken: 'l1',
      now: NOW,
    }).run()
    expect(stale.results).toEqual([])
    const fresh = await claimInlineStatement(db, {
      id: 'msg_d',
      version: 3,
      leaseToken: 'l1',
      now: NOW,
    }).run()
    expect(fresh.results).toEqual([{ id: 'msg_d', version: 4 }])
    await revertInlineClaimStatement(db, {
      id: 'msg_d',
      leaseToken: 'l1',
      status: 'draft',
      now: NOW,
    }).run()
    expect(await messageRow(db, 'msg_d')).toMatchObject({
      status: 'draft',
      attempts: 0,
      lease_token: null,
      next_attempt_at: null,
    })
  })
})

describe('finalize guards', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('changes nothing with a stale lease token, hooks included', async () => {
    await insertMessage(db, { id: 'msg_1' })
    await claimForTest(db, 'msg_1', 'lease_current')
    const ctx: SendHookContext = {
      messageId: 'msg_1',
      kind: 'compose',
      finalStatus: 'sent',
      now: NOW + 1000,
      to: ['jane@acme.ai'],
      fromAddress: 'sales@weaveward.com',
      subject: 'Hello',
      ycSlug: null,
      context: null,
      campaignId: null,
      campaignRecipientId: null,
      replyToInboundId: null,
      providerId: 're_1',
      failureClass: null,
      lastError: null,
      createdBy: null,
    }
    const results = await db.batch([
      finalizeSentStatement(db, {
        id: 'msg_1',
        leaseToken: 'lease_stale',
        providerId: 're_1',
        now: NOW + 1000,
      }),
      ...mailSendHooks().compose.onSent(ctx, db),
    ])
    expect(results.map((result) => result.meta.changes)).toEqual([0, 0])
    expect(await messageRow(db, 'msg_1')).toMatchObject({
      status: 'sending',
      lease_token: 'lease_current',
    })
    expect(await auditActions(db)).toEqual([])
  })

  it('does not send when the lease was lost before dispatch', async () => {
    await insertMessage(db, { id: 'msg_1' })
    await claimForTest(db, 'msg_1', 'lease_current')
    const h = harness()
    const deps = h.deps()
    const outcome = await deps.pipeline.dispatchClaimed('msg_1', 'lease_stale', requestBudget(deps))
    expect(outcome).toMatchObject({ state: 'queued', reason: 'retry_scheduled' })
    expect(h.mailer.calls).toEqual([])
    expect(await messageRow(db, 'msg_1')).toMatchObject({ status: 'sending', cap_day: null })
  })
})

describe('sweep_expired_leases', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('requeues only expired leases and keeps the idempotency generation', async () => {
    await insertMessage(db, {
      id: 'msg_dead',
      status: 'sending',
      leaseToken: 'lease_dead',
      leaseExpiresAt: NOW - 1,
      attempts: 2,
      generation: 2,
      capDay: TODAY,
      firstUsedAt: NOW - 10 * MINUTE,
    })
    await insertMessage(db, {
      id: 'msg_alive',
      status: 'sending',
      leaseToken: 'lease_alive',
      leaseExpiresAt: NOW + MINUTE,
      attempts: 1,
    })
    const result = await sweepExpiredLeasesStatement(db, NOW).run()
    expect(result.meta.changes).toBe(1)
    expect(await messageRow(db, 'msg_dead')).toMatchObject({
      status: 'queued',
      lease_token: null,
      next_attempt_at: NOW,
      attempts: 2,
      idem_generation: 2,
      idem_first_used_at: NOW - 10 * MINUTE,
      cap_day: TODAY,
      failure_class: 'unknown',
      error_code: 'lease_expired',
    })
    expect(await messageRow(db, 'msg_alive')).toMatchObject({
      status: 'sending',
      lease_token: 'lease_alive',
    })
  })
})
