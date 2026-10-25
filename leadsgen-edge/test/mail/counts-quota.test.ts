import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { resetDb } from '../support/db'
import { apiClient, type ApiClient } from './api'
import { auditActions, HOUR, insertMessage, NOW, setPause, TODAY } from './helpers'

const db = env.DB
const DAY = 24 * HOUR

let api: ApiClient

async function inbound(id: string, options: { read?: boolean; archived?: boolean } = {}) {
  await db
    .prepare(
      `INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, thread_key, raw_size,
         parse_status, forward_status, is_read, archived_at)
       VALUES (?1, ?2, 'jane@acme.ai', 'sales@weaveward.com', ?1, 100, 'parsed', 'forwarded', ?3, ?4)`,
    )
    .bind(id, NOW, options.read ? 1 : 0, options.archived ? NOW : null)
    .run()
}

describe('GET /api/mail/counts', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('counts the badges in one indexed statement', async () => {
    await inbound('inb_1')
    await inbound('inb_2', { read: true })
    await inbound('inb_3', { archived: true })
    await insertMessage(db, { id: 'msg_draft', status: 'draft' })
    await insertMessage(db, { id: 'msg_sched', status: 'scheduled' })
    await insertMessage(db, { id: 'msg_queued' })
    await insertMessage(db, {
      id: 'msg_sending',
      status: 'sending',
      leaseToken: 'l',
      leaseExpiresAt: NOW + 1,
    })
    await insertMessage(db, {
      id: 'msg_failed',
      status: 'failed',
      failureClass: 'invalid',
      failedAt: NOW,
    })
    await insertMessage(db, {
      id: 'msg_failed_old',
      status: 'failed',
      failureClass: 'invalid',
      failedAt: NOW - 8 * DAY,
      createdAt: NOW - 8 * DAY,
    })
    const response = await api.get('/api/mail/counts')
    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      inbox_unread: 1,
      drafts: 1,
      scheduled: 1,
      outbox: 2,
      failed: 1,
    })
  })
})

describe('GET /api/mail/quota', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('reports usage by kind, the cap, the pause and the KV budget', async () => {
    await insertMessage(db, {
      id: 'msg_c',
      status: 'sent',
      providerId: 'r1',
      sentAt: NOW,
      capDay: TODAY,
      to: ['a@x.io', 'b@x.io'],
    })
    await insertMessage(db, {
      id: 'msg_o',
      kind: 'outreach',
      ycSlug: 'acme',
      status: 'sent',
      providerId: 'r2',
      sentAt: NOW,
      capDay: TODAY,
    })
    await insertMessage(db, {
      id: 'msg_h',
      kind: 'hunt',
      ycSlug: 'beta',
      status: 'queued',
      capDay: TODAY,
    })
    await insertMessage(db, {
      id: 'msg_old',
      status: 'sent',
      providerId: 'r3',
      sentAt: NOW - DAY,
      capDay: '2026-10-24',
      to: ['a@x.io', 'b@x.io', 'c@x.io'],
    })
    await db
      .prepare("INSERT INTO daily_counters (day, name, value) VALUES (?1, 'kv_writes', 7)")
      .bind(TODAY)
      .run()
    await setPause(db, NOW + HOUR, 'quota_exhausted')
    await db
      .prepare("UPDATE scheduler_state SET provider_detail = 'Resend responded 429' WHERE id = 1")
      .run()

    const response = await api.get('/api/mail/quota')
    expect(response.status).toBe(200)
    expect(response.body).toEqual({
      day: TODAY,
      sent_today: 4,
      daily_cap: 50,
      remaining: 46,
      outreach_sent_today: 2,
      outreach_daily_limit: 20,
      resets_at: '2026-10-26T00:00:00.000Z',
      paused_until: new Date(NOW + HOUR).toISOString(),
      pause_reason: 'quota_exhausted',
      by_kind: { compose: 2, reply: 0, campaign: 0, test: 0, outreach: 1, hunt: 1 },
      provider_detail: 'Resend responded 429',
      kv: { writes_today: 7, upload_ceiling: 900, inbound_ceiling: 600 },
    })
  })

  it('feeds GET /api/settings through the real MailInfo', async () => {
    await insertMessage(db, {
      id: 'msg_c',
      status: 'sent',
      providerId: 'r1',
      sentAt: NOW,
      capDay: TODAY,
    })
    await db
      .prepare(
        `INSERT INTO identities (id, address, display_name, signature, is_default, created_at, updated_at)
         VALUES ('idn_b', 'support@weaveward.com', NULL, '', 0, ?1, ?1),
                ('idn_a', 'sales@weaveward.com', 'Weaveward Sales', 'Cheers', 1, ?1, ?1)`,
      )
      .bind(NOW)
      .run()
    const response = await api.get('/api/settings')
    expect(response.body).toMatchObject({
      quota: {
        day: TODAY,
        sent_today: 1,
        daily_cap: 50,
        remaining: 49,
        paused_until: null,
        pause_reason: null,
      },
      identities: [
        {
          id: 'idn_a',
          address: 'sales@weaveward.com',
          display_name: 'Weaveward Sales',
          is_default: true,
        },
        { id: 'idn_b', address: 'support@weaveward.com', display_name: null, is_default: false },
      ],
    })
  })
})

describe('GET and PUT /api/mail/config', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('reads the default cap and overrides it under version control', async () => {
    expect((await api.get('/api/mail/config')).body).toEqual({
      daily_send_cap: null,
      effective_daily_send_cap: 50,
      default_daily_send_cap: 50,
      max: 100,
      version: 1,
    })
    const updated = await api.send('PUT', '/api/mail/config', { daily_send_cap: 10, version: 1 })
    expect(updated.status).toBe(200)
    expect(updated.body).toMatchObject({
      daily_send_cap: 10,
      effective_daily_send_cap: 10,
      version: 2,
    })
    expect(await auditActions(db)).toEqual(['settings.cap_changed'])

    const stale = await api.send('PUT', '/api/mail/config', { daily_send_cap: 20, version: 1 })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ code: 'version_conflict', details: { current_version: 2 } })
    expect(await auditActions(db)).toEqual(['settings.cap_changed'])

    const stop = await api.send('PUT', '/api/mail/config', { daily_send_cap: 0, version: 2 })
    expect(stop.body).toMatchObject({ daily_send_cap: 0, effective_daily_send_cap: 0 })
    const reset = await api.send('PUT', '/api/mail/config', { daily_send_cap: null, version: 3 })
    expect(reset.body).toMatchObject({
      daily_send_cap: null,
      effective_daily_send_cap: 50,
      version: 4,
    })
    const summaries = await db
      .prepare('SELECT summary FROM audit_log ORDER BY id')
      .all<{ summary: string }>()
    expect(summaries.results.map((row) => row.summary)).toEqual([
      'Riandra Diva set the daily send cap to 10',
      'Riandra Diva set the daily send cap to 0, which stops all sending',
      'Riandra Diva reset the daily send cap to the default (50)',
    ])
  })

  it('validates the cap range and requires a version', async () => {
    for (const body of [
      { daily_send_cap: 101, version: 1 },
      { daily_send_cap: -1, version: 1 },
      { daily_send_cap: 5 },
    ]) {
      const response = await api.send('PUT', '/api/mail/config', body)
      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({ code: 'validation_failed' })
    }
    expect((await api.send('POST', '/api/mail/config', {})).status).toBe(405)
  })
})
