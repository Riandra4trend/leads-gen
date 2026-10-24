import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { SESSION_IDLE_MS } from '../../src/auth/sessions'
import { HOUR_MS, DAY_MS } from '../../src/lib/time'
import { insertSession, seedUser, TEST_PASSWORD, type SeededUser } from '../support/auth'
import { fixedClock, TEST_NOW, type FixedClock } from '../support/clock'
import { countRows, resetDb } from '../support/db'
import { getRequest, jsonRequest } from '../support/requests'
import { makeWorker, type TestWorker } from '../support/worker'

const CLEARED = '__Host-lg_session=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax'

let clock: FixedClock
let worker: TestWorker
let user: SeededUser

type SessionRow = { last_seen_at: number; expires_at: number; absolute_expires_at: number }

function readSession(sessionId: string) {
  return env.DB.prepare(
    'SELECT last_seen_at, expires_at, absolute_expires_at FROM sessions WHERE id = ?1',
  )
    .bind(sessionId)
    .first<SessionRow>()
}

function health(cookie: string) {
  return worker.fetch(getRequest('/api/health', { cookie }))
}

describe('sessions', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
    clock = fixedClock(TEST_NOW)
    worker = makeWorker({ clock })
    user = await seedUser(env.DB, { email: 'riandra@weaveward.com', now: clock.now() })
  })

  it('accepts a live session and expires it after 7 idle days', async () => {
    const session = await insertSession(env.DB, user.id, { now: clock.now() })
    expect((await health(session.cookie)).status).toBe(200)
    clock.set(TEST_NOW + SESSION_IDLE_MS)
    const expired = await health(session.cookie)
    expect(expired.status).toBe(401)
    expect(expired.headers.get('Set-Cookie')).toBe(CLEARED)
    expect(await readSession(session.sessionId)).toBeNull()
  })

  it('expires a session at its absolute lifetime even when recently used', async () => {
    const session = await insertSession(env.DB, user.id, {
      now: clock.now(),
      absoluteExpiresAt: TEST_NOW + DAY_MS,
    })
    clock.set(TEST_NOW + DAY_MS - 1)
    expect((await health(session.cookie)).status).toBe(200)
    clock.set(TEST_NOW + DAY_MS)
    expect((await health(session.cookie)).status).toBe(401)
  })

  it('renews only after an hour and never past the absolute expiry', async () => {
    const session = await insertSession(env.DB, user.id, { now: clock.now() })
    clock.set(TEST_NOW + 30 * 60_000)
    expect((await health(session.cookie)).status).toBe(200)
    expect((await readSession(session.sessionId))?.last_seen_at).toBe(TEST_NOW)

    clock.set(TEST_NOW + HOUR_MS)
    expect((await health(session.cookie)).status).toBe(200)
    expect(await readSession(session.sessionId)).toEqual({
      last_seen_at: TEST_NOW + HOUR_MS,
      expires_at: TEST_NOW + HOUR_MS + SESSION_IDLE_MS,
      absolute_expires_at: TEST_NOW + 30 * DAY_MS,
    })

    for (let day = 6; day <= 29; day += 6) {
      clock.set(TEST_NOW + day * DAY_MS)
      expect((await health(session.cookie)).status).toBe(200)
    }
    const renewed = await readSession(session.sessionId)
    expect(renewed?.expires_at).toBe(TEST_NOW + 30 * DAY_MS)
    clock.set(TEST_NOW + 30 * DAY_MS)
    expect((await health(session.cookie)).status).toBe(401)
  })

  it('serves a burst of requests from the isolate cache with one renewal write', async () => {
    const session = await insertSession(env.DB, user.id, { now: clock.now() })
    clock.set(TEST_NOW + 2 * HOUR_MS)
    for (let i = 0; i < 3; i++) expect((await health(session.cookie)).status).toBe(200)
    expect((await readSession(session.sessionId))?.last_seen_at).toBe(TEST_NOW + 2 * HOUR_MS)
  })

  it('rejects a session of a user disabled after sign-in once the cache entry is stale', async () => {
    const session = await insertSession(env.DB, user.id, { now: clock.now() })
    expect((await health(session.cookie)).status).toBe(200)
    await env.DB.prepare('UPDATE users SET disabled = 1 WHERE id = ?1').bind(user.id).run()
    clock.advance(15_000)
    expect((await health(session.cookie)).status).toBe(401)
  })

  it('logout deletes the row, clears the cookie and evicts the isolate cache', async () => {
    const session = await insertSession(env.DB, user.id, { now: clock.now() })
    expect((await health(session.cookie)).status).toBe(200)
    const response = await worker.fetch(
      jsonRequest('/api/auth/logout', { cookie: session.cookie, body: {} }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get('Set-Cookie')).toBe(CLEARED)
    expect(await readSession(session.sessionId)).toBeNull()
    expect((await health(session.cookie)).status).toBe(401)
    const audit = await env.DB.prepare('SELECT action FROM audit_log').first<{ action: string }>()
    expect(audit?.action).toBe('auth.logout')
  })

  it('logout accepts an empty body without a content type', async () => {
    const session = await insertSession(env.DB, user.id, { now: clock.now() })
    const response = await worker.fetch('/api/auth/logout', {
      method: 'POST',
      headers: { cookie: session.cookie, 'sec-fetch-site': 'same-origin' },
    })
    expect(response.status).toBe(200)
  })

  it('password change revokes the other sessions and keeps the current one', async () => {
    const current = await insertSession(env.DB, user.id, { now: clock.now() })
    const other = await insertSession(env.DB, user.id, { now: clock.now() })
    const third = await insertSession(env.DB, user.id, { now: clock.now() })
    expect((await health(other.cookie)).status).toBe(200)

    const response = await worker.fetch(
      jsonRequest('/api/auth/password', {
        cookie: current.cookie,
        body: { current_password: TEST_PASSWORD, new_password: 'a much better passphrase' },
      }),
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, revoked_sessions: 2 })
    expect(await countRows(env.DB, 'sessions')).toBe(1)
    expect((await health(current.cookie)).status).toBe(200)
    expect((await health(other.cookie)).status).toBe(401)
    expect((await health(third.cookie)).status).toBe(401)

    const row = await env.DB.prepare(
      'SELECT password_hash, password_changed_at FROM users WHERE id = ?1',
    )
      .bind(user.id)
      .first<{ password_hash: string; password_changed_at: number }>()
    expect(row?.password_hash).toMatch(/^pbkdf2_sha256\$100000\$/)
    expect(row?.password_changed_at).toBe(clock.now())
    const audit = await env.DB.prepare('SELECT action FROM audit_log').first<{ action: string }>()
    expect(audit?.action).toBe('auth.password_changed')
  })

  it('password change reports a wrong current password on its field and counts it', async () => {
    const current = await insertSession(env.DB, user.id, { now: clock.now() })
    const response = await worker.fetch(
      jsonRequest('/api/auth/password', {
        cookie: current.cookie,
        body: { current_password: 'wrong', new_password: 'a much better passphrase' },
      }),
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      code: 'invalid_credentials',
      details: { fields: { current_password: expect.any(String) } },
    })
    expect(await countRows(env.DB, 'auth_failures')).toBe(1)
  })

  it('password change validates the new password', async () => {
    const current = await insertSession(env.DB, user.id, { now: clock.now() })
    for (const newPassword of ['too short', 'riandra@weaveward.com']) {
      const response = await worker.fetch(
        jsonRequest('/api/auth/password', {
          cookie: current.cookie,
          body: { current_password: TEST_PASSWORD, new_password: newPassword },
        }),
      )
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({
        code: 'validation_failed',
        details: { fields: { new_password: expect.any(String) } },
      })
    }
  })

  it('password change is rate limited per user', async () => {
    const current = await insertSession(env.DB, user.id, { now: clock.now() })
    for (let i = 0; i < 5; i++) {
      await env.DB.prepare(
        "INSERT INTO auth_failures (kind, email, ip_key, created_at) VALUES ('password_change', ?1, 'unknown', ?2)",
      )
        .bind(user.email, clock.now() - 60_000)
        .run()
    }
    const response = await worker.fetch(
      jsonRequest('/api/auth/password', {
        cookie: current.cookie,
        body: { current_password: TEST_PASSWORD, new_password: 'a much better passphrase' },
      }),
    )
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('840')
    expect(await response.json()).toMatchObject({ code: 'rate_limited' })
  })
})
