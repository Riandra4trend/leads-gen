import { SESSION_COOKIE } from '../../src/auth/cookies'
import { hashPassword } from '../../src/auth/password'
import { SESSION_ABSOLUTE_MS, SESSION_IDLE_MS, sessionIdFromToken } from '../../src/auth/sessions'
import type { SessionUser } from '../../src/contracts/http'
import type { Env } from '../../src/env'
import { newId, randomToken } from '../../src/lib/ids'
import { formRequest } from './requests'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'

export const TEST_PASSWORD = 'correct horse battery staple'
export const TEST_HASH_ITERATIONS = 10_000

export type SeededUser = SessionUser & { password: string }

export async function seedUser(
  db: D1Database,
  options: {
    email: string
    password?: string
    name?: string | null
    disabled?: boolean
    now?: number
  },
): Promise<SeededUser> {
  const password = options.password ?? TEST_PASSWORD
  const now = options.now ?? Date.now()
  const user: SessionUser = {
    id: newId('usr'),
    email: options.email.trim().toLowerCase(),
    name: options.name ?? null,
  }
  const passwordHash = await hashPassword(password, { iterations: TEST_HASH_ITERATIONS })
  await db
    .prepare(
      `INSERT INTO users (id, email, name, password_hash, disabled, password_changed_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, ?6)`,
    )
    .bind(user.id, user.email, user.name, passwordHash, options.disabled ? 1 : 0, now)
    .run()
  return { ...user, password }
}

export type TestSession = { token: string; sessionId: string; cookie: string }

export async function insertSession(
  db: D1Database,
  userId: string,
  options: {
    now?: number
    lastSeenAt?: number
    expiresAt?: number
    absoluteExpiresAt?: number
  } = {},
): Promise<TestSession> {
  const now = options.now ?? Date.now()
  const token = randomToken(32)
  const sessionId = await sessionIdFromToken(token)
  const absoluteExpiresAt = options.absoluteExpiresAt ?? now + SESSION_ABSOLUTE_MS
  const expiresAt = Math.min(options.expiresAt ?? now + SESSION_IDLE_MS, absoluteExpiresAt)
  await db
    .prepare(
      `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, absolute_expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    )
    .bind(sessionId, userId, now, options.lastSeenAt ?? now, expiresAt, absoluteExpiresAt)
    .run()
  return { token, sessionId, cookie: `${SESSION_COOKIE}=${token}` }
}

export async function sessionCookie(
  db: D1Database,
  userId: string,
  options: { now?: number } = {},
): Promise<string> {
  return (await insertSession(db, userId, options)).cookie
}

export function cookieFromSetCookie(setCookie: string | null): string {
  const pair = (setCookie ?? '').split(';')[0]
  if (!pair.startsWith(`${SESSION_COOKIE}=`) || pair === `${SESSION_COOKIE}=`) {
    throw new Error(`expected a session cookie, got: ${setCookie}`)
  }
  return pair
}

export async function loginCookie(
  worker: ExportedHandler<Env>,
  workerEnv: Env,
  email: string,
  password: string,
): Promise<string> {
  const ctx = createExecutionContext()
  const response = await worker.fetch!(
    formRequest('/login', { email, password, next: '/' }),
    workerEnv,
    ctx,
  )
  await waitOnExecutionContext(ctx)
  if (response.status !== 303) throw new Error(`login failed with status ${response.status}`)
  return cookieFromSetCookie(response.headers.get('Set-Cookie'))
}
