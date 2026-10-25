import PostalMime, {
  addressParser,
  decodeWords,
  type Address,
  type Attachment,
  type Email,
  type Mailbox,
} from 'postal-mime'
import { formatFrom } from '../lib/email-address'

// Column limits of inbound_messages and inbound_attachments (DESIGN 8.3, 8.4).
export const INBOUND_LIMITS = {
  envelopeFrom: 512,
  envelopeTo: 254,
  fromAddress: 320,
  fromName: 200,
  replyTo: 320,
  subject: 998,
  dateHeader: 128,
  idHeader: 998,
  references: 50,
  addressEntries: 50,
  addressJson: 8192,
  authResults: 2048,
  text: 65_536,
  html: 262_144,
  filename: 255,
  contentType: 127,
  contentId: 255,
  error: 500,
} as const

// A token must match ^<[^<>\s]{1,250}>$ (8.3); a longer one never matches as a whole.
const ID_TOKENS = /<[^<>\s]{1,250}>/g
const BARE_ID = /^[^<>\s]{1,250}$/
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_CHARS = /[/\\\u0000-\u001f\u007f]/g

// Bounds postal-mime's work on hostile structure; a message over them is kept headers-only.
const PARSE_OPTIONS = {
  attachmentEncoding: 'arraybuffer',
  maxNestingDepth: 50,
  maxPartCount: 500,
} as const

export type HeaderFields = {
  envelopeFrom: string
  envelopeTo: string
  fromAddress: string | null
  fromName: string | null
  replyTo: string | null
  to: string[]
  cc: string[]
  subject: string
  dateHeader: string | null
  messageId: string | null
  inReplyTo: string | null
  references: string[]
  // The first id of the full References header, which may be longer than the 50 kept.
  rootReference: string | null
  authResults: string | null
}

export type ParsedAttachment = {
  filename: string
  contentType: string
  contentId: string | null
  disposition: 'attachment' | 'inline'
  content: Uint8Array
}

export type ParsedBody = {
  textBody: string | null
  textTruncated: boolean
  htmlBody: string | null
  htmlOmitted: boolean
  attachments: ParsedAttachment[]
}

// Cuts at `max` UTF-16 units without splitting a surrogate pair.
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.charCodeAt(max - 1)
  return text.slice(0, cut >= 0xd800 && cut <= 0xdbff ? max - 1 : max)
}

function nullable(text: string, max: number): string | null {
  const trimmed = text.trim()
  return trimmed === '' ? null : clip(trimmed, max)
}

function singleLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
}

function decoded(text: string): string {
  try {
    return decodeWords(text)
  } catch {
    return text
  }
}

function mailboxes(value: string | null): Mailbox[] {
  if (value === null || value.trim() === '') return []
  try {
    return addressParser(value, { flatten: true }).filter(
      (entry: Address): entry is Mailbox =>
        typeof entry.address === 'string' && entry.address !== '',
    )
  } catch {
    return []
  }
}

// "Name <addr>" strings, at most 50 entries and 8 KiB of JSON.
function addressList(value: string | null): string[] {
  const entries: string[] = []
  let size = 2
  for (const mailbox of mailboxes(value).slice(0, INBOUND_LIMITS.addressEntries)) {
    const entry = formatFrom(singleLine(mailbox.name), singleLine(mailbox.address))
    const cost = JSON.stringify(entry).length + 1
    if (size + cost > INBOUND_LIMITS.addressJson) break
    entries.push(entry)
    size += cost
  }
  return entries
}

export function messageIdTokens(value: string | null): string[] {
  if (value === null) return []
  return value.match(ID_TOKENS) ?? []
}

// Angle brackets kept; a bare id from a sloppy mailer is wrapped, anything else is dropped.
export function messageIdOf(value: string | null): string | null {
  if (value === null) return null
  const token = messageIdTokens(value)[0]
  if (token !== undefined) return token
  const bare = value.trim()
  return BARE_ID.test(bare) ? `<${bare}>` : null
}

// Every mail runs through header extraction, whatever its size, so each value is cut before parsing.
const HEADER_INPUT_MAX = {
  from: 2048,
  'reply-to': 2048,
  to: 32_768,
  cc: 32_768,
  subject: 8192,
  date: 1024,
  'message-id': 2048,
  'in-reply-to': 2048,
  references: 65_536,
  'authentication-results': 4096,
} as const

function header(headers: Headers, name: keyof typeof HEADER_INPUT_MAX): string | null {
  const value = headers.get(name)
  return value === null ? null : value.slice(0, HEADER_INPUT_MAX[name])
}

// 8.1 step 1: header fields straight from message.headers, with RFC 2047 words decoded; no body parse.
export function headerFields(message: {
  from: string
  to: string
  headers: Headers
}): HeaderFields {
  const { headers } = message
  const from = mailboxes(header(headers, 'from'))[0]
  const replyTo = mailboxes(header(headers, 'reply-to'))[0]
  const references = messageIdTokens(header(headers, 'references'))
  return {
    envelopeFrom: clip(message.from, INBOUND_LIMITS.envelopeFrom),
    envelopeTo: clip(message.to.trim().toLowerCase(), INBOUND_LIMITS.envelopeTo),
    fromAddress: from === undefined ? null : nullable(from.address, INBOUND_LIMITS.fromAddress),
    fromName: from === undefined ? null : nullable(singleLine(from.name), INBOUND_LIMITS.fromName),
    replyTo: replyTo === undefined ? null : nullable(replyTo.address, INBOUND_LIMITS.replyTo),
    to: addressList(header(headers, 'to')),
    cc: addressList(header(headers, 'cc')),
    subject: clip(singleLine(decoded(header(headers, 'subject') ?? '')), INBOUND_LIMITS.subject),
    dateHeader: nullable(singleLine(header(headers, 'date') ?? ''), INBOUND_LIMITS.dateHeader),
    messageId: messageIdOf(header(headers, 'message-id')),
    inReplyTo: messageIdOf(header(headers, 'in-reply-to')),
    references: references.slice(-INBOUND_LIMITS.references),
    rootReference: references[0] ?? null,
    authResults: nullable(
      header(headers, 'authentication-results') ?? '',
      INBOUND_LIMITS.authResults,
    ),
  }
}

// 8.1: the first id in References, else In-Reply-To, else Message-ID, else the row's own key.
export function threadKeyFor(fields: HeaderFields, inboundId: string): string {
  return fields.rootReference ?? fields.inReplyTo ?? fields.messageId ?? `inbound:${inboundId}`
}

// The ids that may name one of our outbound messages, the direct parent first.
export function threadingIds(fields: HeaderFields): string[] {
  const ids = fields.inReplyTo === null ? [] : [fields.inReplyTo]
  for (const reference of [...fields.references].reverse()) {
    if (!ids.includes(reference)) ids.push(reference)
  }
  return ids
}

export function cleanFilename(input: string | null, position: number): string {
  const cleaned = (input ?? '').replace(UNSAFE_FILENAME_CHARS, '').trim().replace(/^\.+/, '').trim()
  const name = Array.from(cleaned).slice(0, INBOUND_LIMITS.filename).join('')
  return name === '' ? `attachment-${position + 1}` : name
}

// Kept for display only and never used to serve the file.
export function cleanContentType(input: string): string {
  const type = input.split(';')[0].trim().toLowerCase()
  return CONTENT_TYPE.test(type) ? type : 'application/octet-stream'
}

function bytesOf(content: Attachment['content']): Uint8Array {
  if (content instanceof Uint8Array) return content
  if (content instanceof ArrayBuffer) return new Uint8Array(content)
  return new TextEncoder().encode(content)
}

export async function parseMime(raw: Uint8Array): Promise<Email> {
  return PostalMime.parse(raw, PARSE_OPTIONS)
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
}

function decodeEntities(text: string): string {
  return text.replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{2,8});/gi, (match, entity: string) => {
    if (entity[0] !== '#') return ENTITIES[entity.toLowerCase()] ?? match
    const hex = entity[1] === 'x' || entity[1] === 'X'
    const code = hex ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    const valid = code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
    return valid ? String.fromCodePoint(code) : match
  })
}

const BLOCK_TAGS: ReadonlySet<string> = new Set([
  'br',
  'p',
  'div',
  'li',
  'tr',
  'table',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
])

// Text for mail without a text part: one forward scan with indexOf (no backtracking regex over the
// input), script and style dropped, block tags as line breaks, then a single-pass entity decode.
export function htmlToText(html: string): string {
  const lower = html.toLowerCase()
  let out = ''
  let i = 0
  while (i < html.length) {
    const open = html.indexOf('<', i)
    if (open === -1) {
      out += html.slice(i)
      break
    }
    out += html.slice(i, open)
    const close = html.indexOf('>', open)
    if (close === -1) break
    const name = /^<\/?([a-z0-9]+)/.exec(lower.slice(open, Math.min(close + 1, open + 12)))?.[1]
    if (name === 'script' || name === 'style') {
      const end = lower.indexOf(`</${name}`, close)
      const endClose = end === -1 ? -1 : html.indexOf('>', end)
      if (endClose === -1) break
      i = endClose + 1
      continue
    }
    if (name !== undefined && BLOCK_TAGS.has(name)) out += '\n'
    i = close + 1
  }
  const kept: string[] = []
  for (const raw of decodeEntities(out).split(/\r?\n/)) {
    const line = raw.replace(/[ \t\f\v\u00a0]+/g, ' ').trim()
    if (line === '' && (kept.length === 0 || kept[kept.length - 1] === '')) continue
    kept.push(line)
  }
  return kept.join('\n').trim()
}

// 8.3: the text part, else text from at most the first 64 KiB of the HTML; the HTML only when it fits
// whole (truncated HTML renders badly). postal-mime fills only the body types the mail really has.
export function bodiesOf(email: Email): ParsedBody {
  const html = email.html === undefined || email.html === '' ? null : email.html
  const hasText = email.text !== undefined && email.text !== ''
  const source = hasText
    ? email.text
    : html === null
      ? null
      : htmlToText(html.slice(0, INBOUND_LIMITS.text))
  const textBody =
    source === null || source === undefined ? null : clip(source, INBOUND_LIMITS.text)
  const htmlFits = html !== null && html.length <= INBOUND_LIMITS.html
  const cut = hasText
    ? textBody !== null && textBody.length < (email.text ?? '').length
    : html !== null && html.length > INBOUND_LIMITS.text
  return {
    textBody,
    textTruncated: cut,
    htmlBody: htmlFits ? html : null,
    htmlOmitted: html !== null && !htmlFits,
    attachments: email.attachments.map((attachment, position) => ({
      filename: cleanFilename(attachment.filename, position),
      contentType: clip(cleanContentType(attachment.mimeType), INBOUND_LIMITS.contentType),
      contentId:
        attachment.contentId === undefined
          ? null
          : nullable(singleLine(attachment.contentId), INBOUND_LIMITS.contentId),
      disposition: attachment.disposition === 'inline' ? 'inline' : 'attachment',
      content: bytesOf(attachment.content),
    })),
  }
}
