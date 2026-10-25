import { isAllowedSender, normalizeAddress, parseAddress } from '../lib/email-address'

export const FROM_NAME_MAX = 100
export const ADDRESS_MAX = 254
export const MAX_RECIPIENTS = 10

export type RecipientLists = { to: string[]; cc: string[]; bcc: string[] }
export type FieldErrors = Record<string, string>

// 6.2.5: a display name never carries header syntax.
export function cleanDisplayName(input: string | null | undefined): string | null {
  if (input === null || input === undefined) return null
  const cleaned = input.replace(/[\r\n<>"]/g, '').trim()
  return cleaned === '' ? null : cleaned
}

export function senderProblem(address: string, domains: readonly string[]): string | null {
  if (address === '') return 'choose a sender address'
  if (domains.length === 0) return 'sending is disabled: no sender domains are configured'
  if (isAllowedSender(address, domains)) return null
  return `must be an address on ${domains.join(', ')} (lowercase, not a reserved name such as postmaster)`
}

// Send-time recipients are bare, lowercase and unique across to, cc and bcc (first list wins).
export function normalizeRecipientLists(lists: RecipientLists): {
  lists: RecipientLists
  errors: FieldErrors
} {
  const seen = new Set<string>()
  const result: RecipientLists = { to: [], cc: [], bcc: [] }
  const errors: FieldErrors = {}
  for (const field of ['to', 'cc', 'bcc'] as const) {
    lists[field].forEach((raw, index) => {
      const parsed = parseAddress(raw)
      const address = parsed === null ? null : normalizeAddress(parsed.address)
      if (address === null || address.length > ADDRESS_MAX) {
        errors[`${field}.${index}`] =
          `${raw.trim() || 'an empty entry'} is not a valid email address`
        return
      }
      if (seen.has(address)) return
      seen.add(address)
      result[field].push(address)
    })
  }
  return { lists: result, errors }
}

// A blank reply-to means none; anything else must be one valid address.
export function parseReplyTo(input: string | null): { valid: boolean; address: string | null } {
  if (input === null || input.trim() === '') return { valid: true, address: null }
  const parsed = parseAddress(input)
  const address = parsed === null ? null : normalizeAddress(parsed.address)
  if (address === null || address.length > ADDRESS_MAX) return { valid: false, address: null }
  return { valid: true, address }
}
