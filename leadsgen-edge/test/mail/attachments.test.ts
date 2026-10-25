import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TAttachmentMeta } from '../../src/contracts/api'
import { cleanFilename } from '../../src/mail/attachments'
import { resetDb } from '../support/db'
import { apiClient, type ApiClient } from './api'
import { insertAttachment, insertMessage, linkAttachment, TODAY } from './helpers'

const db = env.DB
const PDF_BASE64 = 'JVBERi0xLjQKJcfsj6IK'

let api: ApiClient

function upload(query: string, body: string, headers: Record<string, string> = {}) {
  return api.raw(`/api/mail/attachments?${query}`, {
    method: 'PUT',
    body,
    headers: {
      'content-type': 'text/plain',
      'content-length': String(new TextEncoder().encode(body).byteLength),
      ...headers,
    },
  })
}

async function uploaded(query = 'filename=resume.pdf&content_type=application/pdf') {
  const response = await upload(query, PDF_BASE64)
  expect(response.status).toBe(201)
  return (await response.json()) as TAttachmentMeta
}

describe('attachment upload', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('stores the base64 text as received and reports the decoded size', async () => {
    const meta = await uploaded()
    expect(meta).toEqual({
      id: 'att_000001',
      filename: 'resume.pdf',
      content_type: 'application/pdf',
      size_bytes: 15,
    })
    expect(await env.FILES.get('att/att_000001', 'text')).toBe(PDF_BASE64)
    const row = await db
      .prepare('SELECT purpose, encoding, created_by FROM attachments WHERE id = ?1')
      .bind(meta.id)
      .first()
    expect(row).toEqual({ purpose: 'outbound', encoding: 'base64', created_by: api.user.id })
    const counter = await db
      .prepare("SELECT value FROM daily_counters WHERE day = ?1 AND name = 'kv_writes'")
      .bind(TODAY)
      .first<{ value: number }>()
    expect(counter?.value).toBe(1)
  })

  it('rejects malformed base64, a wrong content type and a missing length', async () => {
    expect((await upload('filename=a.txt', 'not base64!')).status).toBe(400)
    expect(
      (await upload('filename=a.txt', PDF_BASE64, { 'content-type': 'application/json' })).status,
    ).toBe(415)
    const noLength = await api.raw('/api/mail/attachments?filename=a.txt', {
      method: 'PUT',
      body: PDF_BASE64,
      headers: { 'content-type': 'text/plain' },
    })
    expect(noLength.status).toBe(400)
  })

  it('refuses files over 5 MiB decoded', async () => {
    const tooBig = 'A'.repeat(6_990_512)
    const response = await upload('filename=big.bin', tooBig)
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ code: 'payload_too_large' })
    const declared = await upload('filename=big.bin', PDF_BASE64, { 'content-length': '7000001' })
    expect(declared.status).toBe(413)
  })

  it('refuses executable extensions and cleans file names', async () => {
    for (const name of ['setup.exe', 'run.BAT', 'script.js', 'tool.Ps1', 'disk.iso']) {
      const response = await upload(`filename=${encodeURIComponent(name)}`, PDF_BASE64)
      expect(response.status).toBe(400)
    }
    expect(cleanFilename('../../etc/passwd')).toBe('etcpasswd')
    expect(cleanFilename('..\\.hidden\u0000name\r\n.pdf')).toBe('hiddenname.pdf')
    expect(cleanFilename('ü'.repeat(300))).toHaveLength(255)
    expect((await upload('filename=...', PDF_BASE64)).status).toBe(400)
    const meta = await uploaded(`filename=${encodeURIComponent('C:\\Users\\me\\Résumé 2026.pdf')}`)
    expect(meta.filename).toBe('C:UsersmeRésumé 2026.pdf')
    expect(meta.content_type).toBe('application/octet-stream')
  })

  it('answers 429 once the day upload budget is used up', async () => {
    await db
      .prepare("INSERT INTO daily_counters (day, name, value) VALUES (?1, 'kv_writes', 900)")
      .bind(TODAY)
      .run()
    const before = (await env.FILES.list({ prefix: 'att/' })).keys.length
    const response = await upload('filename=a.pdf', PDF_BASE64)
    expect(response.status).toBe(429)
    expect(await response.json()).toMatchObject({
      code: 'storage_budget_exhausted',
      details: { resets_at: '2026-10-26T00:00:00.000Z' },
    })
    expect((await env.FILES.list({ prefix: 'att/' })).keys).toHaveLength(before)
    expect(await db.prepare('SELECT COUNT(*) AS n FROM attachments').first()).toEqual({ n: 0 })
  })

  it('keeps KV metadata ASCII while D1 keeps the real name', async () => {
    const meta = await uploaded(`filename=${encodeURIComponent('Résumé.pdf')}`)
    const { metadata } = await env.FILES.getWithMetadata(`att/${meta.id}`)
    expect(metadata).toEqual({
      filename: 'R_sum_.pdf',
      content_type: 'application/octet-stream',
      size_bytes: 15,
    })
    expect(meta.filename).toBe('Résumé.pdf')
  })
})

describe('attachment download and delete', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('serves metadata and the base64 text with the download profile', async () => {
    const meta = await uploaded(
      `filename=${encodeURIComponent('Résumé "final".pdf')}&content_type=application/pdf`,
    )
    const info = await api.get(`/api/mail/attachments/${meta.id}`)
    expect(info.body).toEqual(meta)

    const response = await api.raw(`/api/mail/attachments/${meta.id}/content`, { method: 'GET' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PDF_BASE64)
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="R_sum_ _final_.pdf.b64.txt"/,
    )
    expect(response.headers.get('x-attachment-filename')).toBe(
      encodeURIComponent('Résumé "final".pdf'),
    )
    expect(response.headers.get('x-attachment-content-type')).toBe('application/pdf')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
  })

  it('answers 404 for unknown and inbound attachments', async () => {
    expect((await api.get('/api/mail/attachments/att_missing')).status).toBe(404)
    await db
      .prepare(
        `INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_at)
         VALUES ('att_in', 'in/inb_1/0', 'inbound', 'raw', 'a.png', 'image/png', 3, 0)`,
      )
      .run()
    expect((await api.get('/api/mail/attachments/att_in')).status).toBe(404)
    expect((await api.raw('/api/mail/attachments/att_in/content', { method: 'GET' })).status).toBe(
      404,
    )
  })

  it('deletes only unreferenced attachments, row and KV object together', async () => {
    const meta = await uploaded()
    await insertMessage(db, { id: 'msg_d', status: 'draft' })
    await linkAttachment(db, 'msg_d', meta.id)
    const refused = await api.send('DELETE', `/api/mail/attachments/${meta.id}`)
    expect(refused.status).toBe(409)
    expect(refused.body).toMatchObject({ code: 'invalid_state', details: { reason: 'in_use' } })

    await db.prepare('DELETE FROM message_attachments').run()
    expect((await api.send('DELETE', `/api/mail/attachments/${meta.id}`)).status).toBe(204)
    expect(await env.FILES.get(`att/${meta.id}`)).toBeNull()
    expect((await api.get(`/api/mail/attachments/${meta.id}`)).status).toBe(404)
  })

  it('leaves the row for orphan cleanup when the delete budget is spent', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_keep' })
    await db
      .prepare("INSERT INTO daily_counters (day, name, value) VALUES (?1, 'kv_deletes', 900)")
      .bind(TODAY)
      .run()
    expect((await api.send('DELETE', '/api/mail/attachments/att_keep')).status).toBe(204)
    expect(await env.FILES.get('att/att_keep', 'text')).toBe('JVBERg==')
    expect((await api.get('/api/mail/attachments/att_keep')).status).toBe(200)
  })
})
