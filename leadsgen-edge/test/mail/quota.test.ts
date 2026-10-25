import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { NewOutreachMessage } from '../../src/contracts/mail'
import { finalizeFailedStatement, RESERVE_QUOTA_SQL } from '../../src/mail/claims'
import { resetDb } from '../support/db'
import {
  harness,
  insertAttachment,
  insertMessage,
  messageRow,
  NOW,
  requestBudget,
  sentToday,
  setCap,
  setOutreachLimit,
  TODAY,
} from './helpers'

const db = env.DB
const CAP_VAR = 50

function reserve(id: string, token: string, day = TODAY, now = NOW, capVar = CAP_VAR) {
  return db.prepare(RESERVE_QUOTA_SQL).bind(id, token, day, now, capVar).run()
}

async function sendingMessages(count: number, kind: 'compose' | 'outreach' = 'compose') {
  const ids: string[] = []
  for (let i = 1; i <= count; i++) {
    const id = `msg_${kind}_${String(i).padStart(3, '0')}`
    await insertMessage(db, {
      id,
      kind,
      status: 'sending',
      leaseToken: `lease_${i}`,
      leaseExpiresAt: NOW + 300_000,
      attempts: 1,
      ycSlug: kind === 'outreach' ? `startup-${i}` : null,
    })
    ids.push(id)
  }
  return ids
}

function outreach(id: string, slug: string): NewOutreachMessage {
  return {
    messageId: id,
    kind: 'outreach',
    ycSlug: slug,
    companyName: slug,
    website: null,
    fromAddress: 'riandradiva@weaveward.com',
    fromName: 'Riandra Diva',
    to: `ceo@${slug}.com`,
    replyTo: 'riandradiva@weaveward.com',
    subject: 'Hello',
    body: 'Body',
    resumeAttachmentId: 'att_resume',
    huntRunId: null,
    createdBy: null,
  }
}

describe('daily cap reservation (7.5)', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('stops 20 concurrent reservations at a cap of 5', async () => {
    await setCap(db, 5)
    const ids = await sendingMessages(20)
    const results = await Promise.all(ids.map((id, i) => reserve(id, `lease_${i + 1}`)))
    expect(results.filter((result) => result.meta.changes === 1)).toHaveLength(5)
    expect(await sentToday(db)).toBe(5)
  })

  it('sends exactly the cap when 20 claimed messages dispatch concurrently', async () => {
    await setCap(db, 5)
    const ids = await sendingMessages(20)
    const h = harness()
    const deps = h.deps()
    const outcomes = await Promise.all(
      ids.map((id, i) => deps.pipeline.dispatchClaimed(id, `lease_${i + 1}`, requestBudget(deps))),
    )
    expect(outcomes.filter((outcome) => outcome.state === 'sent')).toHaveLength(5)
    expect(outcomes.filter((outcome) => outcome.state === 'queued')).toHaveLength(15)
    expect(h.mailer.calls).toHaveLength(5)
    expect(await sentToday(db)).toBe(5)
    const waiting = await messageRow(
      db,
      ids.find((_, i) => outcomes[i].state === 'queued')!,
    )
    expect(waiting).toMatchObject({
      status: 'queued',
      error_code: 'daily_cap',
      cap_day: null,
      attempts: 0,
    })
  })

  it('charges the number of distinct recipients', async () => {
    await insertMessage(db, {
      id: 'msg_multi',
      status: 'sending',
      leaseToken: 'lease_m',
      leaseExpiresAt: NOW + 300_000,
      to: ['a@acme.ai', 'b@acme.ai'],
      cc: ['c@acme.ai'],
      bcc: ['d@acme.ai'],
    })
    expect((await reserve('msg_multi', 'lease_m')).meta.changes).toBe(1)
    expect(await messageRow(db, 'msg_multi')).toMatchObject({ cap_day: TODAY, quota_cost: 4 })
    await setCap(db, 6)
    await insertMessage(db, {
      id: 'msg_three',
      status: 'sending',
      leaseToken: 'lease_t',
      leaseExpiresAt: NOW + 300_000,
      to: ['e@acme.ai', 'f@acme.ai', 'g@acme.ai'],
    })
    expect((await reserve('msg_three', 'lease_t')).meta.changes).toBe(0)
  })

  it('never counts a retried message twice', async () => {
    const [id] = await sendingMessages(1)
    expect((await reserve(id, 'lease_1')).meta.changes).toBe(1)
    expect((await reserve(id, 'lease_1')).meta.changes).toBe(0)
    expect(await sentToday(db)).toBe(1)
  })

  it('releases idempotently: a stale lease cannot release twice', async () => {
    const [id] = await sendingMessages(1)
    await reserve(id, 'lease_1')
    const release = (token: string) =>
      finalizeFailedStatement(db, {
        id,
        leaseToken: token,
        now: NOW,
        bumpGeneration: true,
        release: true,
        failureClass: 'invalid',
        errorCode: 'validation_error',
        lastError: 'rejected',
      }).run()
    expect((await release('lease_1')).meta.changes).toBe(1)
    expect((await release('lease_1')).meta.changes).toBe(0)
    expect(await messageRow(db, id)).toMatchObject({
      status: 'failed',
      cap_day: null,
      idem_generation: 2,
    })
    expect(await sentToday(db)).toBe(0)
  })

  it('applies the app_config override at once, and 0 stops everything', async () => {
    const ids = await sendingMessages(3)
    await setCap(db, 1)
    expect((await reserve(ids[0], 'lease_1')).meta.changes).toBe(1)
    expect((await reserve(ids[1], 'lease_2')).meta.changes).toBe(0)
    await setCap(db, null)
    expect((await reserve(ids[1], 'lease_2')).meta.changes).toBe(1)
    await setCap(db, 0)
    expect((await reserve(ids[2], 'lease_3')).meta.changes).toBe(0)
    await setCap(db, null)
    expect((await reserve(ids[2], 'lease_3', TODAY, NOW, 2)).meta.changes).toBe(0)
  })

  it('keeps outreach and hunt within the profile daily limit as well as the global cap', async () => {
    await setOutreachLimit(db, 2)
    const ids = await sendingMessages(3, 'outreach')
    expect((await reserve(ids[0], 'lease_1')).meta.changes).toBe(1)
    expect((await reserve(ids[1], 'lease_2')).meta.changes).toBe(1)
    expect((await reserve(ids[2], 'lease_3')).meta.changes).toBe(0)
    const [compose] = await sendingMessages(1)
    expect((await reserve(compose, 'lease_1')).meta.changes).toBe(1)

    await setOutreachLimit(db, 10)
    await setCap(db, 3)
    expect((await reserve(ids[2], 'lease_3')).meta.changes).toBe(0)
  })

  it('opens a fresh budget at 00:00 UTC', async () => {
    await setCap(db, 1)
    const ids = await sendingMessages(2)
    const lastMoment = Date.UTC(2026, 9, 25, 23, 59, 59, 999)
    expect((await reserve(ids[0], 'lease_1', '2026-10-25', lastMoment)).meta.changes).toBe(1)
    expect((await reserve(ids[1], 'lease_2', '2026-10-25', lastMoment)).meta.changes).toBe(0)
    const midnight = Date.UTC(2026, 9, 26)
    expect((await reserve(ids[1], 'lease_2', '2026-10-26', midnight)).meta.changes).toBe(1)
    expect(await sentToday(db, '2026-10-25')).toBe(1)
    expect(await sentToday(db, '2026-10-26')).toBe(1)
  })
})

describe('createClaimedOutreach', () => {
  beforeEach(async () => {
    await resetDb(db)
    await insertAttachment(db, env.FILES, { id: 'att_resume' })
  })

  it('creates the message claimed and reserved, with the resume attached', async () => {
    const deps = harness().deps()
    const result = await deps.pipeline.createClaimedOutreach(outreach('msg_o1', 'acme'), NOW)
    expect(result).toEqual({ ok: true, messageId: 'msg_o1', leaseToken: 'lease_000001' })
    expect(await messageRow(db, 'msg_o1')).toMatchObject({
      kind: 'outreach',
      status: 'sending',
      cap_day: TODAY,
      quota_cost: 1,
      attempts: 1,
      max_attempts: 4,
      lease_token: 'lease_000001',
      idem_first_used_at: NOW,
    })
    const link = await db
      .prepare('SELECT attachment_id FROM message_attachments WHERE message_id = ?1')
      .bind('msg_o1')
      .first<{ attachment_id: string }>()
    expect(link?.attachment_id).toBe('att_resume')
  })

  it('tells the cap, the outreach limit and an in-progress send apart', async () => {
    const deps = harness().deps()
    expect((await deps.pipeline.createClaimedOutreach(outreach('msg_o1', 'acme'), NOW)).ok).toBe(
      true,
    )
    expect(await deps.pipeline.createClaimedOutreach(outreach('msg_o2', 'acme'), NOW)).toEqual({
      ok: false,
      reason: 'in_progress',
    })
    await setOutreachLimit(db, 1)
    expect(await deps.pipeline.createClaimedOutreach(outreach('msg_o3', 'beta'), NOW)).toEqual({
      ok: false,
      reason: 'outreach_limit_reached',
    })
    await setCap(db, 1)
    await setOutreachLimit(db, 10)
    expect(await deps.pipeline.createClaimedOutreach(outreach('msg_o4', 'gamma'), NOW)).toEqual({
      ok: false,
      reason: 'cap_reached',
    })
    await setCap(db, 0)
    expect(await deps.pipeline.createClaimedOutreach(outreach('msg_o5', 'delta'), NOW)).toEqual({
      ok: false,
      reason: 'cap_reached',
    })
    const count = await db.prepare('SELECT COUNT(*) AS n FROM messages').first<{ n: number }>()
    expect(count?.n).toBe(1)
  })
})
