import type { SessionUser } from '../contracts/http'
import { sha256Hex } from '../lib/crypto'
import { randomToken } from '../lib/ids'
import { DAY_MS, HOUR_MS } from '../lib/time'

export const SESSION_IDLE_MS = 7 * DAY_MS
export const SESSION_ABSOLUTE_MS = 30 * DAY_MS
export const SESSION_TOUCH_AFTER_MS = HOUR_MS
export const SESSION_CACHE_TTL_MS = 15_000
export const SESSION_CACHE_MAX_ENTRIES = 500
export const SESSION_TOKEN_BYTES = 32

export const SESSION_RESOLVE_SQL = `SELECT s.id, s.user_id, s.last_seen_at, s.expires_at, s.absolute_expires_at, u.email, u.name
FROM sessions s JOIN users u ON u.id = s.user_id
WHERE s.id = ?1 AND u.disabled = 0`

export const SESSION_TOUCH_SQL = `UPDATE sessions SET last_seen_at = ?2, expires_at = MIN(?2 + ?3, absolute_expires_at) WHERE id = ?1`

const SESSION_INSERT_SQL = `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at,
  absolute_expires_at, ip, user_agent)
VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7)`
const SESSION_DELETE_SQL = 'DELETE FROM sessions WHERE id = ?1'
const SESSION_DELETE_OTHERS_SQL = 'DELETE FROM sessions WHERE user_id = ?1 AND id <> ?2'

export type ActiveSession = {
  id: string
  user: SessionUser
  lastSeenAt: number
  expiresAt: number
  absoluteExpiresAt: number
}

type SessionRow = {
  id: string
  user_id: string
  last_seen_at: number
  expires_at: number
  absolute_expires_at: number
  email: string
  name: string | null
}

type CacheEntry = ActiveSession & { cachedAt: number }

export type WaitUntil = (promise: Promise<unknown>) => void

// Per-isolate cache: a page load fires a burst of asset requests, and this keeps them to one D1 read.
// Other isolates may honour a revoked session for at most SESSION_CACHE_TTL_MS.
const cache = new Map<string, CacheEntry>()

export function clearSessionCache(): void {
  cache.clear()
}

export function evictSession(sessionId: string): void {
  cache.delete(sessionId)
}

function evictUserSessions(userId: string, keepSessionId: string): void {
  for (const [id, entry] of cache) {
    if (entry.user.id === userId && id !== keepSessionId) cache.delete(id)
  }
}

function remember(session: ActiveSession, now: number): void {
  cache.delete(session.id)
  cache.set(session.id, { ...session, cachedAt: now })
  while (cache.size > SESSION_CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value
    if (oldest === undefined) break
    cache.delete(oldest)
  }
}

function isLive(session: ActiveSession, now: number): boolean {
  return now < session.expiresAt && now < session.absoluteExpiresAt
}

export function sessionIdFromToken(token: string): Promise<string> {
  return sha256Hex(token)
}

export async function createSession(
  db: D1Database,
  input: { userId: string; now: number; ip: string | null; userAgent: string | null },
): Promise<{ token: string; sessionId: string; statement: D1PreparedStatement }> {
  const token = randomToken(SESSION_TOKEN_BYTES)
  const sessionId = await sessionIdFromToken(token)
  const statement = db
    .prepare(SESSION_INSERT_SQL)
    .bind(
      sessionId,
      input.userId,
      input.now,
      input.now + SESSION_IDLE_MS,
      input.now + SESSION_ABSOLUTE_MS,
      input.ip?.slice(0, 64) ?? null,
      input.userAgent?.slice(0, 256) ?? null,
    )
  return { token, sessionId, statement }
}

export function touchSession(db: D1Database, sessionId: string, now: number): Promise<D1Result> {
  return db.prepare(SESSION_TOUCH_SQL).bind(sessionId, now, SESSION_IDLE_MS).run()
}

export function revokeSession(db: D1Database, sessionId: string): D1PreparedStatement {
  evictSession(sessionId)
  return db.prepare(SESSION_DELETE_SQL).bind(sessionId)
}

export function revokeOtherSessions(
  db: D1Database,
  userId: string,
  keepSessionId: string,
): D1PreparedStatement {
  evictUserSessions(userId, keepSessionId)
  return db.prepare(SESSION_DELETE_OTHERS_SQL).bind(userId, keepSessionId)
}

function withTouch(
  db: D1Database,
  session: ActiveSession,
  now: number,
  waitUntil: WaitUntil,
): ActiveSession {
  if (now - session.lastSeenAt < SESSION_TOUCH_AFTER_MS) return session
  waitUntil(touchSession(db, session.id, now))
  return {
    ...session,
    lastSeenAt: now,
    expiresAt: Math.min(now + SESSION_IDLE_MS, session.absoluteExpiresAt),
  }
}

export async function resolveSession(
  db: D1Database,
  token: string,
  now: number,
  waitUntil: WaitUntil,
): Promise<ActiveSession | null> {
  const sessionId = await sessionIdFromToken(token)
  const cached = cache.get(sessionId)
  const fresh = cached !== undefined && now >= cached.cachedAt
  let session: ActiveSession | null =
    fresh && now - cached.cachedAt < SESSION_CACHE_TTL_MS ? cached : null

  if (session === null) {
    const row = await db.prepare(SESSION_RESOLVE_SQL).bind(sessionId).first<SessionRow>()
    if (row === null) {
      evictSession(sessionId)
      return null
    }
    session = {
      id: row.id,
      user: { id: row.user_id, email: row.email, name: row.name },
      lastSeenAt: row.last_seen_at,
      expiresAt: row.expires_at,
      absoluteExpiresAt: row.absolute_expires_at,
    }
  }

  if (!isLive(session, now)) {
    waitUntil(revokeSession(db, sessionId).run())
    return null
  }
  const touched = withTouch(db, session, now, waitUntil)
  if (touched !== session || session !== cached) remember(touched, now)
  return touched
}
