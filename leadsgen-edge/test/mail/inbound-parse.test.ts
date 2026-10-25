import { describe, expect, it } from 'vitest'
import {
  headerFields,
  htmlToText,
  messageIdOf,
  threadingIds,
  threadKeyFor,
} from '../../src/inbound/parse'

function fields(headers: Record<string, string>, to = 'Sales@Weaveward.com') {
  return headerFields({ from: 'bounce@acme.ai', to, headers: new Headers(headers) })
}

describe('inbound header fields (8.1, 8.3)', () => {
  it('decodes RFC 2047 words in the subject and display names', () => {
    const result = fields({
      subject: '=?UTF-8?Q?Caf=C3=A9_menu?= =?ISO-8859-1?Q?_=E9t=E9?=',
      from: '=?UTF-8?B?Sm9zw6kgUmFtw61yZXo=?= <Jose@Acme.ai>',
      to: '"Doe, Jane" <jane@acme.ai>, bob@acme.ai',
    })
    expect(result).toMatchObject({
      envelopeTo: 'sales@weaveward.com',
      subject: 'Café menu été',
      fromAddress: 'Jose@Acme.ai',
      fromName: 'José Ramírez',
      to: ['"Doe, Jane" <jane@acme.ai>', 'bob@acme.ai'],
    })
  })

  it('keeps message ids with their angle brackets and drops malformed ones', () => {
    expect(messageIdOf('<abc@acme.ai>')).toBe('<abc@acme.ai>')
    expect(messageIdOf('  bare-id@acme.ai ')).toBe('<bare-id@acme.ai>')
    expect(messageIdOf('<bad id@acme.ai>')).toBeNull()
    expect(messageIdOf(`<${'x'.repeat(251)}>`)).toBeNull()
    expect(messageIdOf(null)).toBeNull()
  })

  it('keeps the last 50 references but threads by the very first one', () => {
    const references = Array.from({ length: 60 }, (_, i) => `<r${i}@acme.ai>`).join(' ')
    const result = fields({
      references,
      'in-reply-to': '<r59@acme.ai>',
      'message-id': '<me@acme.ai>',
    })
    expect(result.references).toHaveLength(50)
    expect(result.references[0]).toBe('<r10@acme.ai>')
    expect(threadKeyFor(result, 'inb_1')).toBe('<r0@acme.ai>')
    expect(threadingIds(result).slice(0, 2)).toEqual(['<r59@acme.ai>', '<r58@acme.ai>'])
    expect(threadKeyFor(fields({ 'in-reply-to': '<p@acme.ai>' }), 'inb_1')).toBe('<p@acme.ai>')
    expect(threadKeyFor(fields({ 'message-id': '<m@acme.ai>' }), 'inb_1')).toBe('<m@acme.ai>')
    expect(threadKeyFor(fields({}), 'inb_1')).toBe('inbound:inb_1')
  })

  it('bounds address lists to 50 entries and 8 KiB of JSON', () => {
    const many = Array.from({ length: 80 }, (_, i) => `user${i}@acme.ai`).join(', ')
    expect(fields({ cc: many }).cc).toHaveLength(50)
    const wide = Array.from({ length: 40 }, (_, i) => `"${'n'.repeat(300)}" <w${i}@acme.ai>`).join(
      ', ',
    )
    const list = fields({ to: wide }).to
    expect(JSON.stringify(list).length).toBeLessThanOrEqual(8192)
    expect(list.length).toBeLessThan(40)
  })

  it('parses only a bounded prefix of hostile multi-megabyte headers', () => {
    const started = Date.now()
    const result = fields({
      to: 'a@acme.ai, '.repeat(200_000),
      references: '<r@acme.ai> '.repeat(200_000),
      subject: '=?UTF-8?Q?x?= '.repeat(200_000),
    })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(result.to.length).toBeLessThanOrEqual(50)
    expect(result.references).toHaveLength(50)
    expect(result.subject.length).toBeLessThanOrEqual(998)
  })

  it('cuts long header values to their column limits', () => {
    const result = fields(
      { subject: 's'.repeat(2000), date: 'd'.repeat(300) },
      `${'A'.repeat(300)}@x.io`,
    )
    expect(result.subject).toHaveLength(998)
    expect(result.dateHeader).toHaveLength(128)
    expect(result.envelopeTo).toHaveLength(254)
    expect(result.envelopeTo).toBe(result.envelopeTo.toLowerCase())
  })
})

describe('htmlToText (8.3)', () => {
  it('drops script and style, breaks lines at block tags and decodes entities once', () => {
    expect(
      htmlToText(
        '<style>p{}</style><h1>Hi &amp;amp; bye</h1><p>A&nbsp;&lt;b&gt;</p><script>x()</script>B &#169; &#x41;',
      ),
    ).toBe('Hi &amp; bye\n\nA <b>\nB © A')
  })

  it('stays linear on hostile markup', () => {
    const started = Date.now()
    htmlToText('<'.repeat(65_536))
    htmlToText('<script>'.repeat(8_000))
    htmlToText('&#'.repeat(30_000))
    htmlToText(`<p>${'<b'.repeat(30_000)}`)
    expect(Date.now() - started).toBeLessThan(1000)
  })
})
