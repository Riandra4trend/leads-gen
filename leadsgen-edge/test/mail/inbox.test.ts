import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TInbound, TInboundSummary } from '../../src/contracts/api'
import type { Paginated } from '../../src/lib/pagination'
import { resetDb } from '../support/db'
import { fakeEmailMessage } from '../support/fake-email'
import multipart from '../fixtures/mail/multipart-attachment.eml?raw'
import plain from '../fixtures/mail/plain.eml?raw'
import reply from '../fixtures/mail/reply.eml?raw'
import { apiClient, type ApiClient } from './api'
import { insertMessage, NOW } from './helpers'

const db = env.DB

async function deliver(api: ApiClient, raw: string, to = 'sales@weaveward.com') {
  api.h.clock.advance(1000)
  await api.worker.email(fakeEmailMessage({ raw, from: 'bounce@acme.ai', to }))
}

function page(result: { body: Record<string, unknown> | null }) {
  return result.body as unknown as Paginated<TInboundSummary>
}

describe('inbox endpoints (6.2.12)', () => {
  let api: ApiClient

  beforeEach(async () => {
    await resetDb(db)
    const { keys } = await env.FILES.list({ prefix: 'in/' })
    await Promise.all(keys.map((key) => env.FILES.delete(key.name)))
    api = await apiClient()
    await deliver(api, plain)
    await deliver(api, multipart)
    await deliver(api, reply, 'riandradiva@weaveward.com')
  })

  it('lists newest first with snippets, and filters by view, address and search', async () => {
    const all = page(await api.get('/api/mail/inbox'))
    expect(all.data.map((row) => row.id)).toEqual(['inb_000003', 'inb_000002', 'inb_000001'])
    expect(all.data[2]).toEqual({
      id: 'inb_000001',
      received_at: new Date(NOW + 1000).toISOString(),
      envelope_from: 'bounce@acme.ai',
      envelope_to: 'sales@weaveward.com',
      from_address: 'jose@acme.ai',
      from_name: 'José Ramírez',
      subject: 'Pricing question ✅',
      snippet: 'Hi, How much is the annual plan? Jose',
      is_read: false,
      archived: false,
      replied: false,
      attachment_count: 0,
      parse_status: 'parsed',
      forward_status: 'forwarded',
      thread_key: '<plain-1@acme.ai>',
    })
    const toSales = page(await api.get('/api/mail/inbox?to=Sales@Weaveward.com'))
    expect(toSales.data.map((row) => row.id)).toEqual(['inb_000002', 'inb_000001'])
    const byName = page(await api.get('/api/mail/inbox?q=ram%C3%ADrez'))
    expect(byName.data.map((row) => row.id)).toEqual(['inb_000001'])
    const byAddress = page(await api.get('/api/mail/inbox?q=riandradiva'))
    expect(byAddress.data.map((row) => row.id)).toEqual(['inb_000003'])
    const paged = page(await api.get('/api/mail/inbox?per_page=2&page=2'))
    expect(paged.pagination).toEqual({ page: 2, per_page: 2, total: 3, total_pages: 2 })
    expect(paged.data.map((row) => row.id)).toEqual(['inb_000001'])
    expect((await api.get('/api/mail/inbox?view=spam')).status).toBe(400)
  })

  it('marks mail read or unread and archives it, recording who read it', async () => {
    const read = await api.send('PATCH', '/api/mail/inbox/inb_000001', { is_read: true })
    expect(read.body).toMatchObject({ id: 'inb_000001', is_read: true, archived: false })
    expect(
      await db.prepare("SELECT read_by FROM inbound_messages WHERE id = 'inb_000001'").first(),
    ).toEqual({ read_by: api.user.id })
    expect(page(await api.get('/api/mail/inbox?view=unread')).data.map((row) => row.id)).toEqual([
      'inb_000003',
      'inb_000002',
    ])
    expect((await api.get('/api/mail/counts')).body).toMatchObject({ inbox_unread: 2 })

    await api.send('PATCH', '/api/mail/inbox/inb_000002', { archived: true })
    api.h.clock.advance(5000)
    await api.send('PATCH', '/api/mail/inbox/inb_000002', { archived: true, is_read: false })
    const archived = await db
      .prepare("SELECT archived_at, read_by FROM inbound_messages WHERE id = 'inb_000002'")
      .first()
    expect(archived).toEqual({ archived_at: NOW + 3000, read_by: null })
    expect(page(await api.get('/api/mail/inbox')).data.map((row) => row.id)).toEqual([
      'inb_000003',
      'inb_000001',
    ])
    expect(page(await api.get('/api/mail/inbox?view=archived')).data.map((row) => row.id)).toEqual([
      'inb_000002',
    ])
    const restored = await api.send('PATCH', '/api/mail/inbox/inb_000002', { archived: false })
    expect(restored.body).toMatchObject({ archived: false, is_read: false })
    expect((await api.send('PATCH', '/api/mail/inbox/inb_missing', { is_read: true })).status).toBe(
      404,
    )
    expect((await api.send('PATCH', '/api/mail/inbox/inb_000001', { is_read: 'yes' })).status).toBe(
      400,
    )
  })

  it('returns the full message with attachments and its thread', async () => {
    await insertMessage(db, {
      id: 'msg_out',
      status: 'sent',
      providerId: 're_out',
      sentAt: NOW - 3_600_000,
      threadKey: '<root-1@weaveward.com>',
      subject: 'Quick question about Ledgerly',
      fromName: 'Riandra',
      from: 'riandradiva@weaveward.com',
    })
    const detail = (await api.get('/api/mail/inbox/inb_000003')).body as unknown as TInbound
    expect(detail).toMatchObject({
      id: 'inb_000003',
      to: ['Riandra <riandradiva@weaveward.com>'],
      cc: [],
      in_reply_to: '<outbound-1@email.amazonses.com>',
      references: ['<root-1@weaveward.com>', '<outbound-1@email.amazonses.com>'],
      html_body: null,
      text_truncated: false,
      html_omitted: false,
      parse_error: null,
      forward_error: null,
      attachments: [],
    })
    expect(detail.thread.map((item) => [item.type, item.id, item.from, item.status])).toEqual([
      ['outbound', 'msg_out', 'Riandra <riandradiva@weaveward.com>', 'sent'],
      ['inbound', 'inb_000003', 'Grace Hopper <grace@ledgerly.ai>', null],
    ])

    const withFiles = (await api.get('/api/mail/inbox/inb_000002')).body as unknown as TInbound
    expect(withFiles.html_body).toContain('cid:logo@acme.ai')
    expect(withFiles.attachments).toEqual([
      {
        position: 0,
        filename: 'logo.gif',
        content_type: 'image/gif',
        size_bytes: 37,
        content_id: '<logo@acme.ai>',
        disposition: 'inline',
        stored: true,
        not_stored_reason: null,
      },
      {
        position: 1,
        filename: 'contract.pdf',
        content_type: 'application/pdf',
        size_bytes: 24,
        content_id: null,
        disposition: 'attachment',
        stored: true,
        not_stored_reason: null,
      },
    ])
    expect((await api.get('/api/mail/inbox/inb_missing')).status).toBe(404)
  })

  it('serves stored attachments as downloads and answers 404 for missing or expired ones', async () => {
    const response = await api.raw('/api/mail/inbox/inb_000002/attachments/1', { method: 'GET' })
    expect(response.status).toBe(200)
    const bytes = new Uint8Array(await response.arrayBuffer())
    expect(new TextDecoder().decode(bytes)).toBe('%PDF-1.4\n% test fixture\n')
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(response.headers.get('Content-Disposition')).toBe(
      `attachment; filename="contract.pdf"; filename*=UTF-8''contract.pdf`,
    )
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
    expect(response.headers.get('X-Attachment-Content-Type')).toBe('application/pdf')

    await env.FILES.delete('in/inb_000002/0')
    for (const path of [
      '/api/mail/inbox/inb_000002/attachments/0',
      '/api/mail/inbox/inb_000002/attachments/7',
      '/api/mail/inbox/inb_000002/attachments/x',
      '/api/mail/inbox/inb_000001/attachments/0',
    ]) {
      expect((await api.raw(path, { method: 'GET' })).status).toBe(404)
    }
    await db
      .prepare("UPDATE inbound_attachments SET attachment_id = NULL, not_stored_reason = 'expired'")
      .run()
    expect(
      (await api.raw('/api/mail/inbox/inb_000002/attachments/1', { method: 'GET' })).status,
    ).toBe(404)
  })

  it('answers 405 for other methods on inbox paths', async () => {
    const response = await api.send('DELETE', '/api/mail/inbox/inb_000001')
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, PATCH, HEAD')
  })
})
