import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { hashPassword, verifyPassword } from '../../src/auth/password'
import { newId } from '../../scripts/lib/ids.mts'
import {
  seedUserStatements,
  userStateQuery,
  type UserSeed,
  type UserState,
} from '../../scripts/lib/user-sql.mts'
import { insertSession, seedUser } from '../support/auth'
import { countRows, resetDb } from '../support/db'

const EMAIL = 'seed-check@weaveward.com'
const PASSWORD = 'throwaway passphrase for tests'

type AuditRow = {
  action: string
  actor_type: string
  subject_id: string
  summary: string
  detail_json: string
}

async function apply(seed: Omit<UserSeed, 'userId' | 'now'> & { now?: number }): Promise<string> {
  const userId = newId('usr')
  const statements = seedUserStatements({ userId, now: Date.now(), ...seed })
  await env.DB.batch(statements.map((statement) => env.DB.prepare(statement)))
  return userId
}

async function state(): Promise<UserState | null> {
  return env.DB.prepare(userStateQuery(EMAIL)).first<UserState>()
}

async function audit(): Promise<AuditRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT action, actor_type, subject_id, summary, detail_json FROM audit_log ORDER BY id',
  ).all<AuditRow>()
  return results
}

async function storedHash(): Promise<string> {
  const row = await env.DB.prepare('SELECT password_hash FROM users WHERE email = ?1')
    .bind(EMAIL)
    .first<{ password_hash: string }>()
  return row?.password_hash ?? ''
}

describe('seed-user SQL', () => {
  let passwordHash: string

  beforeEach(async () => {
    await resetDb(env.DB)
    passwordHash = await hashPassword(PASSWORD, { iterations: 10_000 })
  })

  it('reports an unknown user', async () => {
    expect(await state()).toEqual({
      user_count: 0,
      disabled: null,
      session_count: 0,
      password_changed_at: null,
    })
  })

  it('creates a user with a verifiable hash and one system audit row', async () => {
    const userId = await apply({
      mode: 'create',
      email: EMAIL,
      name: 'Seed Check',
      passwordHash,
      now: 1000,
    })
    expect(await state()).toEqual({
      user_count: 1,
      disabled: 0,
      session_count: 0,
      password_changed_at: 1000,
    })
    expect(await verifyPassword(PASSWORD, await storedHash())).toBe(true)
    const user = await env.DB.prepare('SELECT id, name FROM users WHERE email = ?1')
      .bind(EMAIL)
      .first()
    expect(user).toEqual({ id: userId, name: 'Seed Check' })
    expect(await audit()).toEqual([
      {
        action: 'auth.user_seeded',
        actor_type: 'system',
        subject_id: userId,
        summary: `User ${EMAIL} created by the seed script`,
        detail_json: '{"mode":"create","source":"seed-user"}',
      },
    ])
  })

  it('leaves an existing user and the audit log alone when creating again', async () => {
    const existing = await seedUser(env.DB, {
      email: EMAIL,
      password: 'the original password',
      now: 5,
    })
    await apply({ mode: 'create', email: EMAIL, name: null, passwordHash, now: 9000 })
    expect(await state()).toMatchObject({ user_count: 1, password_changed_at: 5 })
    expect(await verifyPassword('the original password', await storedHash())).toBe(true)
    expect(await countRows(env.DB, 'audit_log')).toBe(0)
    expect((await env.DB.prepare('SELECT id FROM users').first())?.id).toBe(existing.id)
  })

  it('resets a password, re-enables the user and revokes every session', async () => {
    const existing = await seedUser(env.DB, { email: EMAIL, disabled: true, now: 5 })
    await insertSession(env.DB, existing.id)
    await insertSession(env.DB, existing.id)
    expect((await state())?.session_count).toBe(2)

    await apply({ mode: 'reset-password', email: EMAIL, name: 'Ignored', passwordHash, now: 7000 })
    expect(await state()).toEqual({
      user_count: 1,
      disabled: 0,
      session_count: 0,
      password_changed_at: 7000,
    })
    expect(await verifyPassword(PASSWORD, await storedHash())).toBe(true)
    const user = await env.DB.prepare('SELECT id, name FROM users').first()
    expect(user).toEqual({ id: existing.id, name: null })
    expect((await audit()).map((row) => [row.action, row.subject_id, row.detail_json])).toEqual([
      ['auth.user_seeded', existing.id, '{"mode":"reset_password","source":"seed-user"}'],
    ])
  })

  it('creates the user when a reset targets a missing address', async () => {
    await apply({ mode: 'reset-password', email: EMAIL, name: 'New', passwordHash, now: 42 })
    expect(await state()).toEqual({
      user_count: 1,
      disabled: 0,
      session_count: 0,
      password_changed_at: 42,
    })
  })

  it('disables a user, revokes sessions and writes auth.user_disabled', async () => {
    const existing = await seedUser(env.DB, { email: EMAIL, now: 5 })
    await insertSession(env.DB, existing.id)
    await apply({ mode: 'disable', email: EMAIL, name: null, passwordHash: null, now: 8000 })
    expect(await state()).toEqual({
      user_count: 1,
      disabled: 1,
      session_count: 0,
      password_changed_at: 5,
    })
    expect((await audit()).map((row) => [row.action, row.summary])).toEqual([
      ['auth.user_disabled', `User ${EMAIL} disabled by the seed script; sessions revoked`],
    ])
  })

  it('writes nothing when disabling an unknown user', async () => {
    await apply({ mode: 'disable', email: EMAIL, name: null, passwordHash: null })
    expect(await countRows(env.DB, 'users')).toBe(0)
    expect(await countRows(env.DB, 'audit_log')).toBe(0)
  })

  it('escapes quotes in the address and refuses a hash for nothing', () => {
    const statements = seedUserStatements({
      mode: 'create',
      email: "o'neil@weaveward.com",
      name: null,
      userId: 'usr_X',
      passwordHash,
      now: 1,
    })
    expect(statements[0]).toContain("'o''neil@weaveward.com'")
    expect(() =>
      seedUserStatements({
        mode: 'create',
        email: EMAIL,
        name: null,
        userId: 'usr_X',
        passwordHash: null,
        now: 1,
      }),
    ).toThrow(/needs a password hash/)
  })
})
