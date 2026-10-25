import { asciiLower } from './text'

const ENTITY = /&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|quot|amp|lt|gt|apos|nbsp);/gi

const NAMED: Readonly<Record<string, string>> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  apos: "'",
  nbsp: '\u00a0',
  QUOT: '"',
  AMP: '&',
  LT: '<',
  GT: '>',
}

// HTML maps numeric references in 0x80..0x9F through Windows-1252 (the code points the spec lists).
const C1_REPLACEMENTS: Readonly<Record<number, number>> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
}

function decodeNumeric(reference: string): string {
  const hex = reference[1] === 'x' || reference[1] === 'X'
  const code = parseInt(reference.slice(hex ? 2 : 1), hex ? 16 : 10)
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd'
  return String.fromCodePoint(C1_REPLACEMENTS[code] ?? code)
}

// One pass, so `&amp;quot;` becomes `&quot;` (as html5ever decodes an attribute), never `"`.
export function decodeHtmlEntities(text: string): string {
  if (!text.includes('&')) return text
  return text.replace(ENTITY, (match, reference: string) => {
    if (reference.startsWith('#')) return decodeNumeric(reference)
    return Object.hasOwn(NAMED, reference) ? NAMED[reference] : match
  })
}

// Cloudflare email obfuscation: the first byte is the XOR key for the remaining bytes.
export function decodeCloudflareEmail(encoded: string): string | null {
  if (encoded.length === 0 || encoded.length % 2 !== 0) return null
  const bytes: number[] = []
  for (let i = 0; i < encoded.length; i += 2) {
    const pair = encoded.slice(i, i + 2)
    if (!/^[0-9a-fA-F]{2}$/.test(pair)) return null
    bytes.push(parseInt(pair, 16))
  }
  const [key, ...payload] = bytes
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(payload, (byte) => byte ^ key),
    )
  } catch {
    return null
  }
}

export type MarkupCandidates = { mailtoHrefs: string[]; cfemails: string[] }

const RAW_TEXT_ELEMENTS = new Set([
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
])
const MAX_ATTRIBUTE_VALUE = 2048

function isSpace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
}

function endsTagName(code: number): boolean {
  return isSpace(code) || code === 0x2f || code === 0x3e
}

function endsAttributeName(code: number): boolean {
  return endsTagName(code) || code === 0x3d
}

function skipSpaces(html: string, from: number): number {
  let i = from
  while (i < html.length && isSpace(html.charCodeAt(i))) i += 1
  return i
}

function skipRawText(html: string, from: number, name: string): number {
  let i = from
  for (;;) {
    const close = html.indexOf('</', i)
    if (close === -1) return html.length
    const after = close + 2 + name.length
    if (
      asciiLower(html.slice(close + 2, after)) === name &&
      (after >= html.length || endsTagName(html.charCodeAt(after)))
    ) {
      return close
    }
    i = close + 2
  }
}

type StartTag = { name: string; attributes: Map<string, string>; end: number }

function readStartTag(html: string, nameStart: number): StartTag {
  let i = nameStart
  while (i < html.length && !endsTagName(html.charCodeAt(i))) i += 1
  const name = asciiLower(html.slice(nameStart, i))
  const attributes = new Map<string, string>()
  for (;;) {
    while (i < html.length && (isSpace(html.charCodeAt(i)) || html[i] === '/')) i += 1
    if (i >= html.length) return { name, attributes, end: i }
    if (html[i] === '>') return { name, attributes, end: i + 1 }
    const attributeStart = i
    if (html[i] === '=') i += 1
    while (i < html.length && !endsAttributeName(html.charCodeAt(i))) i += 1
    const attributeName = asciiLower(html.slice(attributeStart, i))
    i = skipSpaces(html, i)
    let value = ''
    if (html[i] === '=') {
      i = skipSpaces(html, i + 1)
      const quote = html[i]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, i + 1)
        const valueEnd = close === -1 ? html.length : close
        value = html.slice(i + 1, valueEnd)
        i = close === -1 ? html.length : close + 1
      } else {
        const valueStart = i
        while (i < html.length && !isSpace(html.charCodeAt(i)) && html[i] !== '>') i += 1
        value = html.slice(valueStart, i)
      }
    }
    // As in the HTML tokenizer, a repeated attribute keeps its first value.
    if (!attributes.has(attributeName)) attributes.set(attributeName, value)
  }
}

// A single forward pass over start tags (comments and raw-text elements skipped), linear in the
// input: the mailto `href` of every <a> and every `data-cfemail` value, entities decoded.
export function scanMarkup(html: string): MarkupCandidates {
  const candidates: MarkupCandidates = { mailtoHrefs: [], cfemails: [] }
  let i = 0
  for (;;) {
    const open = html.indexOf('<', i)
    if (open === -1) return candidates
    i = open + 1
    if (html.startsWith('!--', i)) {
      const close = html.indexOf('-->', i + 3)
      i = close === -1 ? html.length : close + 3
      continue
    }
    if (i >= html.length || !isAsciiAlpha(html.charCodeAt(i))) continue
    const tag = readStartTag(html, i)
    i = tag.end
    const href = tag.attributes.get('href')
    if (tag.name === 'a' && href !== undefined && href.length <= MAX_ATTRIBUTE_VALUE) {
      const decoded = decodeHtmlEntities(href)
      if (decoded.startsWith('mailto:') || decoded.startsWith('MAILTO:')) {
        candidates.mailtoHrefs.push(decoded)
      }
    }
    const cfemail = tag.attributes.get('data-cfemail')
    if (cfemail !== undefined && cfemail.length <= MAX_ATTRIBUTE_VALUE) {
      candidates.cfemails.push(decodeHtmlEntities(cfemail))
    }
    if (RAW_TEXT_ELEMENTS.has(tag.name)) i = skipRawText(html, i, tag.name)
  }
}
