import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TSuppression } from '../../src/contracts/api'
import { normalizeSuppressionAddress, suppressedAmong } from '../../src/mail/suppressions'
import { resetDb } from '../support/db'
import { apiClient, type ApiClient } from './api'
import { auditActions, NOW } from './helpers'

const db = env.DB
let api: ApiClient

async function seedSuppression(address: string, reason: string, createdAt: number) {
  await db
    .prepare(
      'INSERT INTO suppressions (address, reason, detail, created_at) VALUES (?1, ?2, NULL, ?3)',
    )
    .bind(address, reason, createdAt)
    .run()
}

describe('suppression checks', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('matches exact addresses and whole @domains without regard to case', async () => {
    await seedSuppression('jane@acme.ai', 'bounce', NOW)
    await seedSuppression('@spam.io', 'manual', NOW)
    expect(
      await suppressedAmong(db, ['Jane@Acme.ai', 'bob@acme.ai', 'x@SPAM.io', 'x@mail.spam.io']),
    ).toEqual(['Jane@Acme.ai', 'x@SPAM.io'])
    expect(await suppressedAmong(db, [])).toEqual([])
  })

  it('accepts addresses and @domains only', () => {
    expect(normalizeSuppressionAddress(' Jane@Acme.AI ')).toBe('jane@acme.ai')
    expect(normalizeSuppressionAddress('@Acme.ai')).toBe('@acme.ai')
    expect(normalizeSuppressionAddress('@localhost')).toBeNull()
    expect(normalizeSuppressionAddress('nobody')).toBeNull()
    expect(normalizeSuppressionAddress('@')).toBeNull()
  })
})

describe('suppression routes (6.2.10)', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('adds a manual suppression and refuses a duplicate', async () => {
    const response = await api.send('POST', '/api/mail/suppressions', {
      address: 'Jane@Acme.ai',
      detail: 'asked to stop',
    })
    expect(response.status).toBe(201)
    expect(response.body).toEqual({
      address: 'jane@acme.ai',
      reason: 'manual',
      detail: 'asked to stop',
      source_message_id: null,
      created_by: { id: api.user.id, email: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
      created_at: new Date(NOW).toISOString(),
    } satisfies TSuppression)
    const duplicate = await api.send('POST', '/api/mail/suppressions', { address: 'jane@acme.ai' })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body).toMatchObject({ code: 'duplicate' })
    expect(
      (await api.send('POST', '/api/mail/suppressions', { address: 'not-an-address' })).status,
    ).toBe(400)
    expect(await auditActions(db)).toEqual(['settings.suppression_added'])
  })

  it('lists newest first with search and reason filters', async () => {
    await seedSuppression('old@acme.ai', 'bounce', NOW - 2000)
    await seedSuppression('@spam.io', 'manual', NOW - 1000)
    await seedSuppression('new@beta.io', 'complaint', NOW)
    const all = await api.get('/api/mail/suppressions')
    expect((all.body?.data as TSuppression[]).map((s) => s.address)).toEqual([
      'new@beta.io',
      '@spam.io',
      'old@acme.ai',
    ])
    const bounced = await api.get('/api/mail/suppressions?reason=bounce')
    expect((bounced.body?.data as TSuppression[]).map((s) => s.address)).toEqual(['old@acme.ai'])
    const search = await api.get('/api/mail/suppressions?q=spam')
    expect((search.body?.data as TSuppression[]).map((s) => s.address)).toEqual(['@spam.io'])
    expect((await api.get('/api/mail/suppressions?reason=other')).status).toBe(400)
  })

  it('removes a suppression by its URL-encoded address and audits the old reason', async () => {
    await seedSuppression('@spam.io', 'complaint', NOW)
    const removed = await api.send(
      'DELETE',
      `/api/mail/suppressions/${encodeURIComponent('@spam.io')}`,
    )
    expect(removed.status).toBe(204)
    expect((await api.send('DELETE', '/api/mail/suppressions/%40spam.io')).status).toBe(404)
    const audit = await db
      .prepare('SELECT action, summary, detail_json FROM audit_log')
      .first<{ action: string; summary: string; detail_json: string }>()
    expect(audit).toEqual({
      action: 'settings.suppression_removed',
      summary: 'Riandra Diva removed @spam.io from suppressions (was complaint)',
      detail_json: '{"reason":"complaint"}',
    })
  })
})
