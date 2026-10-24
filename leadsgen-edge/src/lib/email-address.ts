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
const SAFE_DISPLAY_NAME = /^[A-Za-z0-9 .'-]*$/
const NAME_AND_ADDRESS = /^(.*?)\s*<([^<>]*)>$/s

export type ParsedAddress = { name: string | null; address: string }

export function isEmailAddress(value: string): boolean {
  const at = value.indexOf('@')
  if (at === -1) return false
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

export function normalizeAddress(address: string): string {
  return address.trim().toLowerCase()
}

export function parseAddress(input: string): ParsedAddress | null {
  const trimmed = input.trim()
  const match = NAME_AND_ADDRESS.exec(trimmed)
  if (match) {
    const address = match[2].trim()
    if (!isEmailAddress(address)) return null
    const name = match[1]
      .trim()
      .replace(/^"(.*)"$/s, '$1')
      .trim()
    return { name: name === '' ? null : name, address }
  }
  return isEmailAddress(trimmed) ? { name: null, address: trimmed } : null
}

export function domainOf(address: string): string {
  return address.slice(address.indexOf('@') + 1).toLowerCase()
}

export function formatFrom(name: string | null | undefined, address: string): string {
  if (address === '') return ''
  const display = (name ?? '').replace(/[\r\n]+/g, ' ').trim()
  if (display === '') return address
  if (SAFE_DISPLAY_NAME.test(display)) return `${display} <${address}>`
  return `"${display.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}" <${address}>`
}

export function isAllowedSender(address: string, domains: readonly string[]): boolean {
  if (address !== address.trim().toLowerCase()) return false
  const parts = address.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  return (
    domains.includes(domain) &&
    SENDER_LOCAL_PART.test(local) &&
    !RESERVED_LOCAL_PARTS.includes(local)
  )
}
