export const RESERVED_LOCAL_PARTS: readonly string[] = [
  'postmaster',
  'abuse',
  'hostmaster',
  'webmaster',
  'mailer-daemon',
  'root',
  'noreply',
  'no-reply',
]

const SENDER_LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/
const NAME_AND_ADDRESS = /^(.*?)\s*<([^<>]*)>$/s
const LIST_SEPARATORS = new Set([',', ';', '\n', '\r', '\t'])

export type TParsedAddress = { name: string | null; address: string }

export function isEmailAddress(value: string): boolean {
  const at = value.indexOf('@')
  if (at === -1) {
    return false
  }
  const local = value.slice(0, at)
  const domain = value.slice(at + 1)
  return (
    local.length > 0 &&
    domain.includes('.') &&
    !domain.startsWith('.') &&
    !domain.endsWith('.') &&
    !/\s/u.test(value)
  )
}

export function parseAddress(input: string): TParsedAddress | null {
  const trimmed = input.trim()
  const match = NAME_AND_ADDRESS.exec(trimmed)
  if (match) {
    const address = match[2].trim()
    if (!isEmailAddress(address)) {
      return null
    }
    const name = match[1]
      .trim()
      .replace(/^"(.*)"$/s, '$1')
      .trim()
    return { name: name === '' ? null : name, address }
  }
  return isEmailAddress(trimmed) ? { name: null, address: trimmed } : null
}

export function bareAddress(input: string): string | null {
  return parseAddress(input)?.address.toLowerCase() ?? null
}

export function isAllowedSender(address: string, domains: readonly string[]): boolean {
  if (address !== address.trim().toLowerCase()) {
    return false
  }
  const parts = address.split('@')
  if (parts.length !== 2) {
    return false
  }
  const [local, domain] = parts
  return (
    domains.includes(domain) &&
    SENDER_LOCAL_PART.test(local) &&
    !RESERVED_LOCAL_PARTS.includes(local)
  )
}

export function splitAddressList(text: string): string[] {
  const parts: string[] = []
  let current = ''
  let quoted = false
  let bracketed = false
  for (const char of text) {
    if (char === '"') {
      quoted = !quoted
    } else if (!quoted && char === '<') {
      bracketed = true
    } else if (!quoted && char === '>') {
      bracketed = false
    }
    if (!quoted && !bracketed && LIST_SEPARATORS.has(char)) {
      if (current.trim()) {
        parts.push(current.trim())
      }
      current = ''
      continue
    }
    current += char
  }
  if (current.trim()) {
    parts.push(current.trim())
  }
  return parts
}
