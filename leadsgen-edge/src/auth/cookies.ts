export const SESSION_COOKIE = '__Host-lg_session'
export const SESSION_COOKIE_MAX_AGE_SECONDS = 2_592_000

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/
const ATTRIBUTES = 'Path=/; Max-Age=%s; Secure; HttpOnly; SameSite=Lax'

export function serializeSessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; ${ATTRIBUTES.replace('%s', String(SESSION_COOKIE_MAX_AGE_SECONDS))}`
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; ${ATTRIBUTES.replace('%s', '0')}`
}

function sessionCookieValue(cookieHeader: string | null | undefined): string | null {
  for (const part of (cookieHeader ?? '').split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1) continue
    if (part.slice(0, separator).trim() === SESSION_COOKIE) return part.slice(separator + 1).trim()
  }
  return null
}

export function hasSessionCookie(cookieHeader: string | null | undefined): boolean {
  return sessionCookieValue(cookieHeader) !== null
}

export function readSessionToken(cookieHeader: string | null | undefined): string | null {
  const value = sessionCookieValue(cookieHeader)
  return value !== null && TOKEN_FORMAT.test(value) ? value : null
}
