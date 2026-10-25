import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { RESEND_EMAILS_URL } from '../../src/mail/resend'
import { countingDb } from '../support/counting-db'
import { resetDb } from '../support/db'
import { fakeFetch } from '../support/fake-fetch'
import { fakeLeadsInfo } from '../support/fake-leads-info'
import { fakeMailer } from '../support/fake-mailer'
import { sequentialIds } from '../support/ids'
import { makeWorker } from '../support/worker'
import { fixedClock } from '../support/clock'
import {
  insertAttachment,
  insertMessage,
  linkAttachment,
  messageRow,
  MINUTE,
  NOW,
  TODAY,
} from './helpers'

const db = env.DB
// A minute that is not a cleanup minute (minute % 15 != 7).
const TICK_AT = Date.UTC(2026, 9, 25, 9, 1)

async function tickSummary() {
  const row = await db
    .prepare('SELECT last_tick_summary_json FROM scheduler_state WHERE id = 1')
    .first<{ last_tick_summary_json: string }>()
  return JSON.parse(row?.last_tick_summary_json ?? '{}') as {
    steps: Record<string, Record<string, number>>
    errors: unknown[]
  }
}

describe('mail steps inside the real cron tick', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('sweeps a dead attempt and dispatches due mail with the same idempotency key', async () => {
    const mailer = fakeMailer()
    const worker = makeWorker({
      clock: fixedClock(TICK_AT),
      mailer,
      ids: sequentialIds(),
      random: () => 0,
      leads: () => fakeLeadsInfo(),
    })
    await insertMessage(db, {
      id: 'msg_due',
      status: 'scheduled',
      scheduledAt: TICK_AT - MINUTE,
      nextAttemptAt: TICK_AT - MINUTE,
    })
    await insertMessage(db, {
      id: 'msg_later',
      status: 'scheduled',
      scheduledAt: TICK_AT + MINUTE,
      nextAttemptAt: TICK_AT + MINUTE,
    })
    await insertMessage(db, {
      id: 'msg_dead',
      status: 'sending',
      leaseToken: 'lease_dead',
      leaseExpiresAt: TICK_AT - 1,
      attempts: 1,
      generation: 2,
      capDay: TODAY,
      firstUsedAt: TICK_AT - 6 * MINUTE,
    })

    await worker.scheduled(TICK_AT)

    expect((await messageRow(db, 'msg_due')).status).toBe('sent')
    expect((await messageRow(db, 'msg_later')).status).toBe('scheduled')
    expect(await messageRow(db, 'msg_dead')).toMatchObject({
      status: 'sent',
      idem_generation: 2,
      attempts: 2,
    })
    expect(mailer.calls.map((call) => call.idempotencyKey).sort()).toEqual([
      'msg_dead:g2',
      'msg_due:g1',
    ])
    const summary = await tickSummary()
    expect(summary.steps.sweep).toEqual({ requeued: 1 })
    expect(summary.steps.dispatch).toMatchObject({ claimed: 2, sent: 2 })
    expect(summary.errors).toEqual([])
  })
})

describe('tick budget', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('stays within 40 fetches and 40 D1 queries with 20 due messages and the real Resend adapter', async () => {
    let accepted = 0
    const fetcher = fakeFetch({
      [RESEND_EMAILS_URL]: () => {
        accepted += 1
        return { status: 200, body: JSON.stringify({ id: `re_${accepted}` }) }
      },
    })
    await insertAttachment(db, env.FILES, { id: 'att_shared', content: 'JVBERg==' })
    for (let i = 1; i <= 20; i++) {
      const id = `msg_${String(i).padStart(2, '0')}`
      await insertMessage(db, { id, nextAttemptAt: NOW })
      await linkAttachment(db, id, 'att_shared')
    }
    const counting = countingDb(db)
    const worker = makeWorker({
      clock: fixedClock(TICK_AT),
      fetch: fetcher,
      ids: sequentialIds(),
      random: () => 0,
      leads: () => fakeLeadsInfo(),
    })
    const workerEnv = {
      ...env,
      DB: counting.db,
      MAILER: 'resend',
      RESEND_API_KEY: 're_test_placeholder',
    }

    await worker.scheduled(TICK_AT, workerEnv)

    expect(fetcher.count(RESEND_EMAILS_URL)).toBe(5)
    expect(fetcher.calls.length).toBeLessThanOrEqual(40)
    expect(counting.count()).toBeLessThanOrEqual(40)
    const sent = await db
      .prepare("SELECT COUNT(*) AS n FROM messages WHERE status = 'sent'")
      .first<{ n: number }>()
    expect(sent?.n).toBe(5)
    const call = fetcher.calls[0]
    expect(call.headers['user-agent']).toBe('leadsgen-edge/1.0 (+https://sales.weaveward.com)')
    expect(call.headers['idempotency-key']).toMatch(/^msg_\d{2}:g1$/)
  })
})
