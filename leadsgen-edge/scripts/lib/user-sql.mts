import { sqlInteger, sqlNullableText, sqlString, sqlText } from './sql-literal.mts'

export type SeedMode = 'create' | 'reset-password' | 'disable'

export type UserSeed = {
  mode: SeedMode
  email: string
  name: string | null
  userId: string
  passwordHash: string | null
  now: number
}

export type UserState = {
  user_count: number
  disabled: number | null
  session_count: number
  password_changed_at: number | null
}

const SOURCE = 'seed-user'

export function userStateQuery(email: string): string {
  const address = sqlString(email)
  const userId = `(SELECT id FROM users WHERE email = ${address})`
  return [
    'SELECT',
    `  (SELECT COUNT(*) FROM users WHERE email = ${address}) AS user_count,`,
    `  (SELECT disabled FROM users WHERE email = ${address}) AS disabled,`,
    `  (SELECT COUNT(*) FROM sessions WHERE user_id = ${userId}) AS session_count,`,
    `  (SELECT password_changed_at FROM users WHERE email = ${address}) AS password_changed_at`,
  ].join('\n')
}

function auditInsert(seed: UserSeed, action: string, summary: string, from: string): string {
  const detail = JSON.stringify({ mode: seed.mode.replace('-', '_'), source: SOURCE })
  return [
    'INSERT INTO audit_log (at, actor_type, action, subject_type, subject_id, summary, detail_json)',
    `SELECT ${sqlInteger(seed.now)}, 'system', ${sqlString(action)}, 'user', id, ${sqlText(summary)},`,
    `  ${sqlString(detail)}`,
    from,
  ].join('\n')
}

function upsertUser(seed: UserSeed, onConflict: string): string {
  if (seed.passwordHash === null) throw new Error(`${seed.mode} needs a password hash`)
  const now = sqlInteger(seed.now)
  return [
    'INSERT INTO users (id, email, name, password_hash, disabled, password_changed_at, created_at, updated_at)',
    `VALUES (${sqlString(seed.userId)}, ${sqlString(seed.email)}, ${sqlNullableText(seed.name)},`,
    `  ${sqlString(seed.passwordHash)}, 0, ${now}, ${now}, ${now})`,
    onConflict,
  ].join('\n')
}

function revokeSessions(email: string): string {
  return `DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE email = ${sqlString(email)})`
}

export function seedUserStatements(seed: UserSeed): string[] {
  const byEmail = `FROM users WHERE email = ${sqlString(seed.email)}`
  switch (seed.mode) {
    case 'create':
      return [
        upsertUser(seed, 'ON CONFLICT (email) DO NOTHING'),
        auditInsert(
          seed,
          'auth.user_seeded',
          `User ${seed.email} created by the seed script`,
          `FROM users WHERE id = ${sqlString(seed.userId)}`,
        ),
      ]
    case 'reset-password':
      return [
        upsertUser(
          seed,
          [
            'ON CONFLICT (email) DO UPDATE SET password_hash = excluded.password_hash,',
            '  password_changed_at = excluded.password_changed_at, updated_at = excluded.updated_at, disabled = 0',
          ].join('\n'),
        ),
        revokeSessions(seed.email),
        auditInsert(
          seed,
          'auth.user_seeded',
          `Password of ${seed.email} reset by the seed script; sessions revoked`,
          byEmail,
        ),
      ]
    case 'disable':
      return [
        `UPDATE users SET disabled = 1, updated_at = ${sqlInteger(seed.now)} WHERE email = ${sqlString(seed.email)}`,
        revokeSessions(seed.email),
        auditInsert(
          seed,
          'auth.user_disabled',
          `User ${seed.email} disabled by the seed script; sessions revoked`,
          byEmail,
        ),
      ]
  }
}
