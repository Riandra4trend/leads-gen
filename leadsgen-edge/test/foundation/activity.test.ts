import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TActivity } from '../../src/contracts/api'
import { auditStatement, type AuditEntry } from '../../src/lib/audit'
import type { Paginated } from '../../src/lib/pagination'
import { insertSession, seedUser, type SeededUser } from '../support/auth'
import { TEST_NOW } from '../support/clock'
import { resetDb } from '../support/db'
import { getRequest } from '../support/requests'
import { makeWorker } from '../support/worker'

let alice: SeededUser
let bob: SeededUser
let cookie: string

async function audit(entries: AuditEntry[]) {
  await env.DB.batch(entries.map((entry) => auditStatement(env.DB, entry)))
}

async function activity(query = ''): Promise<{ status: number; body: Paginated<TActivity> }> {
  const response = await makeWorker().fetch(getRequest(`/api/activity${query}`, { cookie }))
  return { status: response.status, body: (await response.json()) as Paginated<TActivity> }
}

describe('GET /api/activity', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    alice = await seedUser(env.DB, { email: 'alice@weaveward.com', name: 'Alice', now: TEST_NOW })
    bob = await seedUser(env.DB, { email: 'bob@weaveward.com', now: TEST_NOW })
    cookie = (await insertSession(env.DB, alice.id, { now: TEST_NOW })).cookie
    const asAlice = { type: 'user' as const, userId: alice.id, email: alice.email }
    const asBob = { type: 'user' as const, userId: bob.id, email: bob.email }
    await audit([
      { at: TEST_NOW - 5000, actor: asAlice, action: 'auth.login', summary: 'Alice signed in' },
      {
        at: TEST_NOW - 4000,
        actor: asBob,
        action: 'mail.sent',
        subjectType: 'message',
        subjectId: 'msg_1',
        summary: 'bob sent "Hi" to jane@acme.ai',
        detail: { recipients: 1 },
      },
      {
        at: TEST_NOW - 3000,
        actor: { type: 'system' },
        action: 'mail.paused',
        summary: 'Sending paused for 30 minutes',
      },
      {
        at: TEST_NOW - 3000,
        actor: { type: 'webhook' },
        action: 'settings.suppression_added',
        subjectType: 'suppression',
        subjectId: 'x@x.co',
        summary: 'x@x.co suppressed after a bounce',
      },
      {
        at: TEST_NOW - 2000,
        actor: asAlice,
        action: 'campaign.launched',
        subjectType: 'campaign',
        subjectId: 'cmp_1',
        summary: 'Alice launched Blast',
      },
      { at: TEST_NOW - 1000, actor: asBob, action: 'mail.sent', summary: 'bob sent "Yo"' },
    ])
  })

  it('lists newest first with the TActivity shape and Rust pagination', async () => {
    const { status, body } = await activity()
    expect(status).toBe(200)
    expect(body.pagination).toEqual({ page: 1, per_page: 20, total: 6, total_pages: 1 })
    expect(body.data.map((row) => row.summary)).toEqual([
      'bob sent "Yo"',
      'Alice launched Blast',
      'x@x.co suppressed after a bounce',
      'Sending paused for 30 minutes',
      'bob sent "Hi" to jane@acme.ai',
      'Alice signed in',
    ])
    const mail = body.data[4]
    expect(mail).toEqual({
      id: expect.any(Number),
      at: new Date(TEST_NOW - 4000).toISOString(),
      action: 'mail.sent',
      category: 'mail',
      summary: 'bob sent "Hi" to jane@acme.ai',
      actor_type: 'user',
      actor: { id: bob.id, email: 'bob@weaveward.com', name: null },
      subject_type: 'message',
      subject_id: 'msg_1',
      detail: { recipients: 1 },
    })
    expect(body.data[2]).toMatchObject({ actor_type: 'webhook', actor: null, detail: null })
  })

  it('breaks ties on the same timestamp by id descending', async () => {
    const { body } = await activity()
    const tied = body.data.filter((row) => row.at === new Date(TEST_NOW - 3000).toISOString())
    expect(tied[0].id).toBeGreaterThan(tied[1].id)
  })

  it('filters by category through the action prefix', async () => {
    const mail = await activity('?category=mail')
    expect(mail.body.data.map((row) => row.action)).toEqual([
      'mail.sent',
      'mail.paused',
      'mail.sent',
    ])
    const settings = await activity('?category=settings')
    expect(settings.body.pagination.total).toBe(1)
  })

  it('filters by actor and subject', async () => {
    const byBob = await activity(`?actor_user_id=${bob.id}`)
    expect(byBob.body.data.every((row) => row.actor?.id === bob.id)).toBe(true)
    expect(byBob.body.pagination.total).toBe(2)
    const campaign = await activity('?subject_type=campaign&subject_id=cmp_1')
    expect(campaign.body.data.map((row) => row.summary)).toEqual(['Alice launched Blast'])
  })

  it('treats blank filters as absent', async () => {
    expect((await activity('?category=&subject_type=')).body.pagination.total).toBe(6)
  })

  it('paginates and returns an empty page past the end', async () => {
    const page2 = await activity('?per_page=4&page=2')
    expect(page2.body.data).toHaveLength(2)
    expect(page2.body.pagination).toEqual({ page: 2, per_page: 4, total: 6, total_pages: 2 })
    const beyond = await activity('?per_page=4&page=9')
    expect(beyond.body.data).toEqual([])
  })

  it('rejects unknown filter values and bad paging with validation_failed', async () => {
    for (const query of [
      '?category=billing',
      '?subject_type=planet',
      '?page=abc',
      '?page=1&page=2',
    ]) {
      const response = await makeWorker().fetch(getRequest(`/api/activity${query}`, { cookie }))
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ code: 'validation_failed' })
    }
  })

  it('keeps the row with a null actor when the user is deleted', async () => {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(bob.id).run()
    await env.DB.prepare('DELETE FROM users WHERE id = ?1').bind(bob.id).run()
    const { body } = await activity('?category=mail')
    expect(body.data[0]).toMatchObject({ actor_type: 'user', actor: null })
  })
})
