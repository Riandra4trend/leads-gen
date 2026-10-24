import { MINUTE_MS } from '../lib/time'

export const AUTH_WINDOW_MS = 15 * MINUTE_MS
export const LOGIN_EMAIL_LIMIT = 5
export const LOGIN_IP_LIMIT = 20
export const PASSWORD_CHANGE_LIMIT = 5

export type AuthFailureKind = 'login' | 'password_change'
export type AuthRateKey = { kind: AuthFailureKind; email: string; ipKey: string; now: number }
export type AuthRateResult = { allowed: true } | { allowed: false; retryAfterSeconds: number }

export const AUTH_RATE_CHECK_SQL = `SELECT
  (SELECT COUNT(*) FROM auth_failures WHERE kind = ?1 AND email = ?2 AND created_at > ?4) AS email_failures,
  (SELECT COUNT(*) FROM auth_failures WHERE kind = ?1 AND ip_key = ?3 AND created_at > ?4) AS ip_failures,
  (SELECT MIN(created_at) FROM auth_failures WHERE kind = ?1 AND email = ?2 AND created_at > ?4) AS oldest`

export const AUTH_FAILURE_INSERT_SQL = `INSERT INTO auth_failures (kind, email, ip_key, created_at) VALUES (?1, ?2, ?3, ?4)`

type RateRow = { email_failures: number; ip_failures: number; oldest: number | null }

function secondsUntil(ms: number): number {
  return Math.max(1, Math.ceil(ms / 1000))
}

export async function checkAuthRate(db: D1Database, key: AuthRateKey): Promise<AuthRateResult> {
  const since = key.now - AUTH_WINDOW_MS
  const row = await db
    .prepare(AUTH_RATE_CHECK_SQL)
    .bind(key.kind, key.email.slice(0, 254), key.ipKey, since)
    .first<RateRow>()
  const emailFailures = row?.email_failures ?? 0
  const ipFailures = row?.ip_failures ?? 0
  const emailLimit = key.kind === 'login' ? LOGIN_EMAIL_LIMIT : PASSWORD_CHANGE_LIMIT
  const emailBlocked = emailFailures >= emailLimit
  const ipBlocked = key.kind === 'login' && ipFailures >= LOGIN_IP_LIMIT
  if (!emailBlocked && !ipBlocked) return { allowed: true }
  const oldest = row?.oldest ?? null
  const retryAfterMs =
    emailBlocked && oldest !== null ? oldest + AUTH_WINDOW_MS - key.now : AUTH_WINDOW_MS
  return { allowed: false, retryAfterSeconds: secondsUntil(retryAfterMs) }
}

export function recordAuthFailure(db: D1Database, key: AuthRateKey): D1PreparedStatement {
  return db
    .prepare(AUTH_FAILURE_INSERT_SQL)
    .bind(key.kind, key.email.slice(0, 254), key.ipKey.slice(0, 64), key.now)
}
