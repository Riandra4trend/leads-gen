import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { InboundDeliveryError } from '../../src/inbound/handler'
import { storeParsed } from '../../src/inbound/store'
import { resetDb } from '../support/db'
import { fakeEmailMessage, type FakeEmailMessage } from '../support/fake-email'
import { unavailableDb } from '../support/unavailable-db'
import { makeWorker, testEnv, type TestWorker } from '../support/worker'
import big from '../fixtures/mail/big.eml?raw'
import htmlOnly from '../fixtures/mail/html-remote-image.eml?raw'
import multipart from '../fixtures/mail/multipart-attachment.eml?raw'
import plain from '../fixtures/mail/plain.eml?raw'
import reply from '../fixtures/mail/reply.eml?raw'
import { auditActions, harness, insertMessage, NOW, TODAY, type Harness } from './helpers'

const db = env.DB
const DAY_SECONDS = 86_400

type InboundRow = {
  id: string
  received_at: number
  envelope_from: string
  envelope_to: string
  from_address: string | null
  from_name: string | null
  reply_to: string | null
  to_json: string
  cc_json: string
  subject: string
  date_header: string | null
  message_id_header: string | null
  in_reply_to: string | null
  references_json: string
  thread_key: string
  auth_results: string | null
  text_body: string | null
  html_body: string | null
  text_truncated: number
  html_omitted: number
  raw_size: number
  parse_status: string
  parse_error: string | null
  forward_status: string
  forward_error: string | null
  attachment_count: number
  linked_message_id: string | null
}

async function inboundRows(): Promise<InboundRow[]> {
  const { results } = await db
    .prepare('SELECT * FROM inbound_messages ORDER BY received_at, id')
    .run<InboundRow>()
  return results
}

async function attachmentRows(inboundId: string) {
  const { results } = await db
    .prepare(
      `SELECT ia.position, ia.filename, ia.content_type, ia.size_bytes, ia.content_id, ia.disposition,
         ia.attachment_id, ia.not_stored_reason, a.kv_key, a.purpose, a.encoding
       FROM inbound_attachments ia LEFT JOIN attachments a ON a.id = ia.attachment_id
       WHERE ia.inbound_id = ?1 ORDER BY ia.position`,
    )
    .bind(inboundId)
    .run<{
      position: number
      filename: string
      content_type: string
      size_bytes: number
      content_id: string | null
      disposition: string
      attachment_id: string | null
      not_stored_reason: string | null
      kv_key: string | null
      purpose: string | null
      encoding: string | null
    }>()
  return results
}

async function clearInboundBlobs(): Promise<void> {
  const { keys } = await env.FILES.list({ prefix: 'in/' })
  await Promise.all(keys.map((key) => env.FILES.delete(key.name)))
}

function message(raw: string, options: Parameters<typeof fakeEmailMessage>[0] = { raw }) {
  return fakeEmailMessage({ from: 'bounce@acme.ai', to: 'Sales@Weaveward.com', ...options, raw })
}

// A multipart message with `count` attachments of `size` bytes each (base64, 76-character lines).
function withAttachments(count: number, size: number): string {
  const body = btoa('a'.repeat(size)).replace(/.{76}/g, '$&\r\n')
  const parts = Array.from(
    { length: count },
    (_, i) =>
      `--b\r\nContent-Type: application/octet-stream\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename="file-${i}.bin"\r\n\r\n${body}\r\n`,
  )
  return `From: a@acme.ai\r\nTo: sales@weaveward.com\r\nSubject: Files\r\nMessage-ID: <files-${count}-${size}@acme.ai>\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nSee attached.\r\n${parts.join('')}--b--\r\n`
}

describe('inbound email handler (8)', () => {
  let h: Harness
  let worker: TestWorker

  beforeEach(async () => {
    await resetDb(db)
    await clearInboundBlobs()
    h = harness()
    worker = makeWorker(h.overrides)
  })

  it('stores the headers-only copy before forwarding, forwards with its id, then parses', async () => {
    let seenAtForward: Pick<InboundRow, 'parse_status' | 'forward_status'> | null = null
    const mail = message(plain, {
      raw: plain,
      forwardImpl: async () => {
        seenAtForward = await db
          .prepare('SELECT parse_status, forward_status FROM inbound_messages')
          .first()
        return { messageId: '<fwd@example.com>' }
      },
    })
    await worker.email(mail)
    expect(seenAtForward).toEqual({ parse_status: 'pending', forward_status: 'pending' })
    expect(mail.forward).toHaveBeenCalledTimes(1)
    const [to, headers] = mail.forward.mock.calls[0]
    expect(to).toBe('forward@example.com')
    expect(Object.fromEntries(headers?.entries() ?? [])).toEqual({
      'x-leadsgen-inbound-id': 'inb_000001',
    })
    expect(mail.setReject).not.toHaveBeenCalled()

    const [row] = await inboundRows()
    expect(row).toMatchObject({
      id: 'inb_000001',
      received_at: NOW,
      envelope_from: 'bounce@acme.ai',
      envelope_to: 'sales@weaveward.com',
      from_address: 'jose@acme.ai',
      from_name: 'José Ramírez',
      reply_to: 'replies@acme.ai',
      subject: 'Pricing question ✅',
      date_header: 'Sun, 25 Oct 2026 08:30:00 +0700',
      message_id_header: '<plain-1@acme.ai>',
      in_reply_to: null,
      thread_key: '<plain-1@acme.ai>',
      auth_results: 'mx.cloudflare.net; dkim=pass header.d=acme.ai; spf=pass smtp.mailfrom=acme.ai',
      html_body: null,
      html_omitted: 0,
      text_truncated: 0,
      raw_size: new TextEncoder().encode(plain).byteLength,
      parse_status: 'parsed',
      forward_status: 'forwarded',
      forward_error: null,
      attachment_count: 0,
    })
    expect(JSON.parse(row.to_json)).toEqual(['Weaveward Sales <sales@weaveward.com>'])
    expect(JSON.parse(row.cc_json)).toEqual(['Bob <bob@acme.ai>', 'ari@weaveward.com'])
    expect(row.text_body).toContain('How much is the annual plan?')
    const summary = await db
      .prepare('SELECT action, summary, actor_type, subject_id FROM audit_log')
      .first()
    expect(summary).toEqual({
      action: 'inbox.received',
      summary: 'Mail from jose@acme.ai to sales@weaveward.com (forwarded to example.com)',
      actor_type: 'system',
      subject_id: 'inb_000001',
    })
  })

  it('puts attachments in KV under a 90-day TTL and records every part', async () => {
    await worker.email(message(multipart))
    const [row] = await inboundRows()
    expect(row).toMatchObject({ parse_status: 'parsed', attachment_count: 2 })
    expect(row.text_body).toContain('The signed contract is attached.')
    expect(row.html_body).toContain('<img src="cid:logo@acme.ai">')
    const attachments = await attachmentRows(row.id)
    expect(attachments).toEqual([
      {
        position: 0,
        filename: 'logo.gif',
        content_type: 'image/gif',
        size_bytes: 37,
        content_id: '<logo@acme.ai>',
        disposition: 'inline',
        attachment_id: 'att_000001',
        not_stored_reason: null,
        kv_key: `in/${row.id}/0`,
        purpose: 'inbound',
        encoding: 'raw',
      },
      {
        position: 1,
        filename: 'contract.pdf',
        content_type: 'application/pdf',
        size_bytes: 24,
        content_id: null,
        disposition: 'attachment',
        attachment_id: 'att_000002',
        not_stored_reason: null,
        kv_key: `in/${row.id}/1`,
        purpose: 'inbound',
        encoding: 'raw',
      },
    ])
    const stored = await env.FILES.getWithMetadata(`in/${row.id}/1`, 'text')
    expect(stored.value).toBe('%PDF-1.4\n% test fixture\n')
    expect(stored.metadata).toEqual({
      filename: 'contract.pdf',
      content_type: 'application/pdf',
      size_bytes: 24,
    })
    const { keys } = await env.FILES.list({ prefix: `in/${row.id}/` })
    expect(keys).toHaveLength(2)
    for (const key of keys) {
      expect(key.expiration).toBeGreaterThan(Date.now() / 1000 + 89 * DAY_SECONDS)
    }
    const counter = await db
      .prepare("SELECT value FROM daily_counters WHERE day = ?1 AND name = 'kv_writes'")
      .bind(TODAY)
      .first<{ value: number }>()
    expect(counter?.value).toBe(2)
  })

  it('refuses attachments over the KV ceiling, over 2 MiB, or beyond the tenth', async () => {
    await db
      .prepare("INSERT INTO daily_counters (day, name, value) VALUES (?1, 'kv_writes', 599)")
      .bind(TODAY)
      .run()
    await worker.email(message(withAttachments(12, 10)))
    const [row] = await inboundRows()
    const reasons = (await attachmentRows(row.id)).map((a) => a.not_stored_reason)
    expect(reasons).toEqual([null, ...Array(9).fill('kv_budget'), 'count_limit', 'count_limit'])

    // A mail under the parse limit cannot carry a file over 2 MiB, so the store is driven directly.
    await db
      .prepare(
        `INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, thread_key, raw_size,
           parse_status, forward_status)
         VALUES ('inb_big', ?1, 'a@acme.ai', 'sales@weaveward.com', 'inbound:inb_big', 10, 'pending', 'forwarded')`,
      )
      .bind(NOW)
      .run()
    const huge = new Uint8Array(2 * 1024 * 1024 + 1)
    await storeParsed(
      h.deps(),
      'inb_big',
      {
        textBody: null,
        textTruncated: false,
        htmlBody: null,
        htmlOmitted: false,
        attachments: [
          {
            filename: 'huge.bin',
            contentType: 'application/octet-stream',
            contentId: null,
            disposition: 'attachment',
            content: huge,
          },
        ],
      },
      1,
      NOW,
    )
    expect(
      (await attachmentRows('inb_big')).map((a) => [a.not_stored_reason, a.size_bytes]),
    ).toEqual([['too_large', huge.byteLength]])
  })

  it('takes a text copy of HTML-only mail and keeps the HTML part', async () => {
    await worker.email(message(htmlOnly, { raw: htmlOnly, to: 'support@weaveward.com' }))
    const [row] = await inboundRows()
    expect(row.html_body).toContain('tracker.example')
    expect(row.text_body).toContain('Digest & news')
    expect(row.text_body).toContain('First item <new>')
    expect(row.text_body).not.toContain('alert(')
    expect(row.text_body).not.toContain('color: red')
  })

  it('cuts text at 64 KiB and omits HTML above 256 KiB', async () => {
    const longText = `From: a@acme.ai\r\nTo: sales@weaveward.com\r\nSubject: Long\r\nMessage-ID: <long@acme.ai>\r\nContent-Type: text/plain\r\n\r\n${'t'.repeat(70_000)}\r\n`
    await worker.email(message(longText))
    const longHtml = `From: a@acme.ai\r\nTo: sales@weaveward.com\r\nSubject: Wide\r\nMessage-ID: <wide@acme.ai>\r\nContent-Type: text/html\r\n\r\n<p>${'w'.repeat(270_000)}</p>\r\n`
    await worker.email(message(longHtml))
    const [text, html] = await inboundRows()
    expect(text).toMatchObject({ text_truncated: 1, html_body: null, html_omitted: 0 })
    expect(text.text_body).toHaveLength(65_536)
    expect(html).toMatchObject({ html_body: null, html_omitted: 1, text_truncated: 1 })
  })

  it('keeps mail above the parse limit headers-only and never reads its body', async () => {
    const mail = message(big)
    expect(mail.rawSize).toBeGreaterThan(524_288)
    let rawRead = false
    Object.defineProperty(mail, 'raw', {
      get() {
        rawRead = true
        return new Response('').body
      },
    })
    await worker.email(mail)
    expect(rawRead).toBe(false)
    expect(mail.forward).toHaveBeenCalledTimes(1)
    const [row] = await inboundRows()
    expect(row).toMatchObject({
      parse_status: 'headers_only',
      forward_status: 'forwarded',
      subject: 'Quarterly report (large)',
      from_address: 'big@acme.ai',
      from_name: 'Big Sender',
      message_id_header: '<big-1@acme.ai>',
      text_body: null,
      attachment_count: 0,
      raw_size: mail.rawSize,
    })
    expect(await auditActions(db)).toEqual(['inbox.received'])
  })

  it('stores a redelivery once and still forwards it, upgrading a failed forward', async () => {
    const failing = message(plain, {
      raw: plain,
      forwardImpl: async () => {
        throw new Error('destination unavailable')
      },
    })
    await worker.email(failing)
    expect((await inboundRows())[0]).toMatchObject({
      forward_status: 'failed',
      forward_error: 'destination unavailable',
    })
    const again = message(plain)
    await worker.email(again)
    const rows = await inboundRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'inb_000001',
      forward_status: 'forwarded',
      parse_status: 'parsed',
    })
    const headers = again.forward.mock.calls[0][1]
    expect(headers?.get('X-Leadsgen-Inbound-Id')).toBe('inb_000001')
    expect(await auditActions(db)).toEqual(['inbox.forward_failed'])
  })

  it('does not throw when storage fails but the forward succeeds', async () => {
    const mail = message(plain)
    await worker.email(mail, testEnv({ DB: unavailableDb() }))
    expect(mail.forward).toHaveBeenCalledTimes(1)
    expect(await inboundRows()).toEqual([])
  })

  it('throws only when the mail was neither stored nor forwarded', async () => {
    const failingForward = message(plain, {
      raw: plain,
      forwardImpl: async () => {
        throw new Error('nope')
      },
    })
    await expect(
      worker.email(failingForward, testEnv({ DB: unavailableDb() })),
    ).rejects.toBeInstanceOf(InboundDeliveryError)
    const notConfigured = message(plain)
    await expect(
      worker.email(notConfigured, testEnv({ DB: unavailableDb(), INBOUND_FORWARD_TO: '' })),
    ).rejects.toBeInstanceOf(InboundDeliveryError)
    expect(notConfigured.forward).not.toHaveBeenCalled()
    expect(failingForward.setReject).not.toHaveBeenCalled()
    expect(notConfigured.setReject).not.toHaveBeenCalled()
  })

  it('keeps the copy without throwing when forwarding fails, is not configured or not allowed', async () => {
    const failing = message(plain, {
      raw: plain,
      forwardImpl: async () => {
        throw new Error('destination unavailable')
      },
    })
    await worker.email(failing)
    await worker.email(message(htmlOnly, { raw: htmlOnly }), testEnv({ INBOUND_FORWARD_TO: '' }))
    const blocked: FakeEmailMessage = message(reply, { raw: reply, canBeForwarded: false })
    await worker.email(blocked)
    const rows = await inboundRows()
    expect(
      rows.map((row) => [row.message_id_header, row.forward_status, row.parse_status]),
    ).toEqual([
      ['<plain-1@acme.ai>', 'failed', 'parsed'],
      ['<digest-42@letters.example>', 'not_configured', 'parsed'],
      ['<reply-7@ledgerly.ai>', 'not_forwardable', 'parsed'],
    ])
    expect(blocked.forward).not.toHaveBeenCalled()
    expect(await auditActions(db)).toEqual([
      'inbox.forward_failed',
      'inbox.received',
      'inbox.received',
    ])
  })

  it('forwards when the runtime does not expose canBeForwarded', async () => {
    const mail = message(plain)
    delete (mail as Partial<FakeEmailMessage>).canBeForwarded
    await worker.email(mail)
    expect(mail.forward).toHaveBeenCalledTimes(1)
  })

  it('marks a message that postal-mime refuses as failed, keeping the forwarded copy', async () => {
    const parts = Array.from({ length: 600 }, () => '--b\r\nContent-Type: text/plain\r\n\r\nx\r\n')
    const hostile = `From: a@acme.ai\r\nTo: sales@weaveward.com\r\nSubject: Parts\r\nMessage-ID: <parts@acme.ai>\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n${parts.join('')}--b--\r\n`
    const mail = message(hostile)
    await worker.email(mail)
    expect(mail.forward).toHaveBeenCalledTimes(1)
    const [row] = await inboundRows()
    expect(row.parse_status).toBe('failed')
    expect(row.parse_error).not.toBeNull()
  })

  it('links a reply to the outbound message it answers and joins its thread', async () => {
    await insertMessage(db, {
      id: 'msg_out',
      status: 'sent',
      providerId: 're_out',
      sentAt: NOW - 3_600_000,
      threadKey: 'msg:msg_out',
      to: ['grace@ledgerly.ai'],
    })
    await db
      .prepare(
        "UPDATE messages SET provider_message_id = '<outbound-1@email.amazonses.com>' WHERE id = 'msg_out'",
      )
      .run()
    await worker.email(message(reply, { raw: reply, to: 'riandradiva@weaveward.com' }))
    const [row] = await inboundRows()
    expect(row).toMatchObject({
      in_reply_to: '<outbound-1@email.amazonses.com>',
      linked_message_id: 'msg_out',
      thread_key: 'msg:msg_out',
    })
    expect(JSON.parse(row.references_json)).toEqual([
      '<root-1@weaveward.com>',
      '<outbound-1@email.amazonses.com>',
    ])
  })

  it('threads unknown replies by the first reference', async () => {
    await worker.email(message(reply, { raw: reply, to: 'riandradiva@weaveward.com' }))
    const [row] = await inboundRows()
    expect(row).toMatchObject({ linked_message_id: null, thread_key: '<root-1@weaveward.com>' })
  })
})
