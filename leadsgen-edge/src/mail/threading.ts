import {
  domainOf,
  formatFrom,
  isAllowedSender,
  normalizeAddress,
  parseAddress,
} from '../lib/email-address'
import { parseStringList } from './stored-json'

const MESSAGE_ID_TOKEN = /^<[^<>\s]{1,250}>$/
const REFERENCES_MAX = 2000
const EARLIER_REFERENCES_KEPT = 19
const REPLY_BODY_MAX = 20_000
const SUBJECT_MAX = 998

// 8.5: outbound messages thread under their own key unless they answer an inbound mail.
export function composeThreadKey(messageId: string): string {
  return `msg:${messageId}`
}

export function replySubject(subject: string): string {
  const flat = subject.replace(/[\r\n]+/g, ' ').trim()
  return (/^re:/i.test(flat) ? flat : `Re: ${flat}`).slice(0, SUBJECT_MAX)
}

function headerToken(value: string): string {
  return value.replace(/[\r\n]/g, '').trim()
}

// In-Reply-To names the parent; References keeps the last 19 earlier ids plus the parent, within 2000
// characters. Every token is revalidated, so stored header values can never inject new headers.
export function replyHeaders(
  messageIdHeader: string | null,
  references: readonly string[],
): Record<string, string> {
  const parent = headerToken(messageIdHeader ?? '')
  if (!MESSAGE_ID_TOKEN.test(parent)) return {}
  const earlier = references
    .map(headerToken)
    .filter((token) => MESSAGE_ID_TOKEN.test(token) && token !== parent)
    .slice(-EARLIER_REFERENCES_KEPT)
  let tokens = [...earlier, parent]
  while (tokens.length > 1 && tokens.join(' ').length > REFERENCES_MAX) tokens = tokens.slice(1)
  return { 'In-Reply-To': parent, References: tokens.join(' ') }
}

export type InboundForReply = {
  id: string
  envelope_to: string
  envelope_from: string
  from_address: string | null
  from_name: string | null
  reply_to: string | null
  to_json: string
  cc_json: string
  subject: string
  date_header: string | null
  received_at: number
  message_id_header: string | null
  references_json: string
  thread_key: string
  text_body: string | null
}

export type ReplyIdentity = {
  address: string
  display_name: string | null
  signature: string
  is_default: boolean
}

export type ReplyDraftContent = {
  fromAddress: string
  fromName: string | null
  to: string[]
  cc: string[]
  subject: string
  bodyText: string
  headers: Record<string, string>
  threadKey: string
  replyToInboundId: string
}

function bareAddress(entry: string): string | null {
  const parsed = parseAddress(entry)
  return parsed === null ? null : normalizeAddress(parsed.address)
}

function utcStamp(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`
}

function quote(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => (line === '' ? '>' : `> ${line}`))
    .join('\n')
}

function chooseSender(
  inbound: InboundForReply,
  identities: readonly ReplyIdentity[],
  profileSender: { address: string; name: string | null } | null,
  senderDomains: readonly string[],
): { address: string; name: string | null; signature: string } {
  const envelopeTo = normalizeAddress(inbound.envelope_to)
  const fallback =
    identities.find((identity) => identity.is_default)?.address ?? profileSender?.address
  const address = isAllowedSender(envelopeTo, senderDomains) ? envelopeTo : (fallback ?? '')
  const identity = identities.find((candidate) => candidate.address === address)
  if (identity !== undefined) {
    return { address, name: identity.display_name, signature: identity.signature }
  }
  const name =
    profileSender !== null && profileSender.address === address ? profileSender.name : null
  return { address, name, signature: '' }
}

// 8.5: the reply draft that POST /api/mail/inbox/:id/reply creates.
export function buildReplyDraft(
  inbound: InboundForReply,
  mode: 'reply' | 'reply_all',
  options: {
    identities: readonly ReplyIdentity[]
    profileSender: { address: string; name: string | null } | null
    senderDomains: readonly string[]
  },
): ReplyDraftContent {
  const sender = chooseSender(
    inbound,
    options.identities,
    options.profileSender,
    options.senderDomains,
  )
  const primary = inbound.reply_to ?? inbound.from_address ?? inbound.envelope_from
  const seen = new Set<string>()
  const primaryAddress = bareAddress(primary)
  if (primaryAddress !== null) seen.add(primaryAddress)
  // Reply all adds the other recipients, minus duplicates and every address of our own domains.
  const isOtherRecipient = (entry: string): boolean => {
    const address = bareAddress(entry)
    if (address === null || seen.has(address)) return false
    seen.add(address)
    return !options.senderDomains.includes(domainOf(address))
  }
  const to = [primary]
  const cc: string[] = []
  if (mode === 'reply_all') {
    to.push(...parseStringList(inbound.to_json).filter(isOtherRecipient))
    cc.push(...parseStringList(inbound.cc_json).filter(isOtherRecipient))
  }

  const signature = sender.signature.trim() === '' ? '' : `${sender.signature}\n\n`
  let bodyText = `\n\n${signature}`
  if (inbound.text_body !== null && inbound.text_body.trim() !== '') {
    const when = inbound.date_header ?? utcStamp(inbound.received_at)
    const author =
      inbound.from_address === null
        ? inbound.envelope_from
        : formatFrom(inbound.from_name, inbound.from_address)
    bodyText += `On ${when}, ${author} wrote:\n${quote(inbound.text_body)}`
  }

  return {
    fromAddress: sender.address,
    fromName: sender.name,
    to,
    cc,
    subject: replySubject(inbound.subject),
    bodyText: bodyText.slice(0, REPLY_BODY_MAX),
    headers: replyHeaders(inbound.message_id_header, parseStringList(inbound.references_json)),
    threadKey: inbound.thread_key,
    replyToInboundId: inbound.id,
  }
}
