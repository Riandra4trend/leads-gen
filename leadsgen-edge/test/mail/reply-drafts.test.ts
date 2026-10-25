import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TMessage, TSendResult } from '../../src/contracts/api'
import {
  buildReplyDraft,
  replyHeaders,
  replySubject,
  type InboundForReply,
} from '../../src/mail/threading'
import { resetDb } from '../support/db'
import { fakeLeadsInfo } from '../support/fake-leads-info'
import { apiClient, type ApiClient } from './api'
import { NOW } from './helpers'

const db = env.DB
const DOMAINS = ['weaveward.com']

function inbound(overrides: Partial<InboundForReply> = {}): InboundForReply {
  return {
    id: 'inb_1',
    envelope_to: 'sales@weaveward.com',
    envelope_from: 'bounce+123@acme.ai',
    from_address: 'jane@acme.ai',
    from_name: 'Jane Doe',
    reply_to: null,
    to_json: JSON.stringify(['Weaveward Sales <sales@weaveward.com>', 'Bob <bob@acme.ai>']),
    cc_json: JSON.stringify(['ari@weaveward.com', 'carol@partner.io', 'BOB@acme.ai']),
    subject: 'Pricing question',
    date_header: 'Sun, 25 Oct 2026 08:30:00 +0700',
    received_at: NOW - 60_000,
    message_id_header: '<abc@acme.ai>',
    references_json: JSON.stringify(['<root@acme.ai>']),
    thread_key: '<root@acme.ai>',
    text_body: 'Hi,\n\nHow much is it?',
    ...overrides,
  }
}

const SALES = {
  address: 'sales@weaveward.com',
  display_name: 'Weaveward Sales',
  signature: 'Cheers,\nSales',
  is_default: false,
}
const ARI = { address: 'ari@weaveward.com', display_name: 'Ari', signature: '', is_default: true }

describe('threading helpers (8.5)', () => {
  it('prefixes Re: once, without regard to case', () => {
    expect(replySubject('Pricing')).toBe('Re: Pricing')
    expect(replySubject('RE: Pricing')).toBe('RE: Pricing')
    expect(replySubject('re:Pricing')).toBe('re:Pricing')
    expect(replySubject('Line\r\nbreak')).toBe('Re: Line break')
  })

  it('builds In-Reply-To and the last 19 References, revalidating every token', () => {
    const references = Array.from({ length: 30 }, (_, i) => `<ref${i}@acme.ai>`)
    const headers = replyHeaders('<parent@acme.ai>', [...references, 'garbage', '<bad id@x>'])
    expect(headers['In-Reply-To']).toBe('<parent@acme.ai>')
    const tokens = headers.References.split(' ')
    expect(tokens).toHaveLength(20)
    expect(tokens[0]).toBe('<ref11@acme.ai>')
    expect(tokens.at(-1)).toBe('<parent@acme.ai>')
    expect(replyHeaders('not-an-id', references)).toEqual({})
    expect(replyHeaders(null, references)).toEqual({})
    expect(replyHeaders('<p@x>\r\nBcc: evil@x.io', [])).toEqual({})
  })

  it('keeps References within 2000 characters', () => {
    const long = Array.from(
      { length: 19 },
      (_, i) => `<${String(i).padStart(3, '0')}${'x'.repeat(240)}@a>`,
    )
    const headers = replyHeaders('<parent@acme.ai>', long)
    expect(headers.References.length).toBeLessThanOrEqual(2000)
    expect(headers.References.endsWith('<parent@acme.ai>')).toBe(true)
  })

  it('replies from the receiving address with its identity, quoting the text part', () => {
    const draft = buildReplyDraft(inbound(), 'reply', {
      identities: [SALES, ARI],
      profileSender: null,
      senderDomains: DOMAINS,
    })
    expect(draft).toEqual({
      fromAddress: 'sales@weaveward.com',
      fromName: 'Weaveward Sales',
      to: ['jane@acme.ai'],
      cc: [],
      subject: 'Re: Pricing question',
      bodyText:
        '\n\nCheers,\nSales\n\nOn Sun, 25 Oct 2026 08:30:00 +0700, Jane Doe <jane@acme.ai> wrote:\n> Hi,\n>\n> How much is it?',
      headers: { 'In-Reply-To': '<abc@acme.ai>', References: '<root@acme.ai> <abc@acme.ai>' },
      threadKey: '<root@acme.ai>',
      replyToInboundId: 'inb_1',
    })
  })

  it('replies to everyone except our own domains and duplicates', () => {
    const draft = buildReplyDraft(inbound({ reply_to: 'Jane <replies@acme.ai>' }), 'reply_all', {
      identities: [SALES],
      profileSender: null,
      senderDomains: DOMAINS,
    })
    expect(draft.to).toEqual(['Jane <replies@acme.ai>', 'Bob <bob@acme.ai>'])
    expect(draft.cc).toEqual(['carol@partner.io'])
  })

  it('falls back to the default identity, then the profile sender', () => {
    const elsewhere = inbound({ envelope_to: 'info@other.io', date_header: null, text_body: null })
    const viaIdentity = buildReplyDraft(elsewhere, 'reply', {
      identities: [SALES, ARI],
      profileSender: { address: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
      senderDomains: DOMAINS,
    })
    expect(viaIdentity).toMatchObject({
      fromAddress: 'ari@weaveward.com',
      fromName: 'Ari',
      bodyText: '\n\n',
    })
    const viaProfile = buildReplyDraft(elsewhere, 'reply', {
      identities: [],
      profileSender: { address: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
      senderDomains: DOMAINS,
    })
    expect(viaProfile).toMatchObject({
      fromAddress: 'riandradiva@weaveward.com',
      fromName: 'Riandra Diva',
    })
    const quoted = buildReplyDraft(inbound({ date_header: null }), 'reply', {
      identities: [],
      profileSender: null,
      senderDomains: DOMAINS,
    })
    expect(quoted.bodyText).toContain('On 2026-10-25 08:59 UTC, Jane Doe <jane@acme.ai> wrote:')
  })

  it('cuts the quoted body at 20,000 characters', () => {
    const draft = buildReplyDraft(inbound({ text_body: 'x'.repeat(50_000) }), 'reply', {
      identities: [],
      profileSender: null,
      senderDomains: DOMAINS,
    })
    expect(draft.bodyText).toHaveLength(20_000)
  })
})

describe('POST /api/mail/inbox/:id/reply', () => {
  let api: ApiClient

  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
    await db
      .prepare(
        `INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, from_address, from_name,
           to_json, cc_json, subject, date_header, message_id_header, references_json, thread_key, text_body,
           raw_size, parse_status, forward_status)
         VALUES ('inb_1', ?1, 'jane@acme.ai', 'sales@weaveward.com', 'jane@acme.ai', 'Jane Doe', '[]', '[]',
           'Pricing question', NULL, '<abc@acme.ai>', '[]', '<abc@acme.ai>', 'How much?', 100, 'parsed',
           'forwarded')`,
      )
      .bind(NOW - 60_000)
      .run()
  })

  it('creates a threaded reply draft that sends and marks the mail replied', async () => {
    const response = await api.send('POST', '/api/mail/inbox/inb_1/reply', { mode: 'reply' })
    expect(response.status).toBe(201)
    const draft = response.body as unknown as TMessage
    expect(draft).toMatchObject({
      kind: 'reply',
      status: 'draft',
      version: 1,
      from_address: 'sales@weaveward.com',
      to: ['jane@acme.ai'],
      subject: 'Re: Pricing question',
      in_reply_to: '<abc@acme.ai>',
      references: '<abc@acme.ai>',
      thread_key: '<abc@acme.ai>',
      reply_to_inbound_id: 'inb_1',
    })
    expect(draft.thread.map((item) => [item.type, item.id])).toEqual([
      ['inbound', 'inb_1'],
      ['outbound', draft.id],
    ])

    const sent = await api.send('POST', `/api/mail/messages/${draft.id}/send`, { version: 1 })
    expect((sent.body as unknown as TSendResult).dispatch.state).toBe('sent')
    expect(api.h.mailer.calls[0].email.headers).toEqual({
      'In-Reply-To': '<abc@acme.ai>',
      References: '<abc@acme.ai>',
    })
    const row = await db
      .prepare('SELECT replied_at FROM inbound_messages WHERE id = ?1')
      .bind('inb_1')
      .first<{ replied_at: number | null }>()
    expect(row?.replied_at).toBe(NOW)
  })

  it('uses the profile sender from LeadsInfo when the receiving address cannot send', async () => {
    await db.prepare("UPDATE inbound_messages SET envelope_to = 'help@elsewhere.io'").run()
    api.h.overrides.leads = () =>
      fakeLeadsInfo({ senderDisplay: 'Riandra Diva <riandradiva@weaveward.com>', senderSet: true })
    const response = await api.send('POST', '/api/mail/inbox/inb_1/reply', { mode: 'reply_all' })
    expect(response.body).toMatchObject({
      from_address: 'riandradiva@weaveward.com',
      from_name: 'Riandra Diva',
    })
  })

  it('answers 404 for unknown mail and 400 for a bad mode', async () => {
    expect(
      (await api.send('POST', '/api/mail/inbox/inb_missing/reply', { mode: 'reply' })).status,
    ).toBe(404)
    expect(
      (await api.send('POST', '/api/mail/inbox/inb_1/reply', { mode: 'forward' })).status,
    ).toBe(400)
  })
})
