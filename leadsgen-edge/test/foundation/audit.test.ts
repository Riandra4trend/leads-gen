import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  AUDIT_DETAIL_MAX,
  auditRow,
  auditStatement,
  guardedAuditStatement,
  type AuditEntry,
} from '../../src/lib/audit'
import { seedUser } from '../support/auth'
import { TEST_NOW } from '../support/clock'
import { countRows, resetDb } from '../support/db'

const db = env.DB

let entry: AuditEntry

const ENTRY_FIELDS: Omit<AuditEntry, 'actor'> = {
  at: TEST_NOW,
  action: 'settings.template_updated',
  subjectType: 'template',
  subjectId: 't'.repeat(200),
  summary: `  ${'s'.repeat(600)}  `,
  detail: { body: 'x'.repeat(AUDIT_DETAIL_MAX) },
  ip: 'i'.repeat(100),
  requestId: '',
}

async function rows() {
  const { results } = await db
    .prepare(
      `SELECT at, actor_type, actor_user_id, actor_email, action, subject_type, subject_id, summary,
         detail_json, ip, request_id FROM audit_log ORDER BY id`,
    )
    .all()
  return results
}

describe('guardedAuditStatement', () => {
  beforeEach(async () => {
    await resetDb(db)
    await db.prepare('UPDATE app_config SET version = 7 WHERE id = 1').run()
    const user = await seedUser(db, { email: 'riandra@weaveward.com', now: TEST_NOW })
    // The email is longer than the 254-character column limit, to show the clipping.
    const email = `${'a'.repeat(260)}@weaveward.com`
    entry = { ...ENTRY_FIELDS, actor: { type: 'user', userId: user.id, email } }
  })

  it('writes the same clipped row as auditStatement when the condition holds', async () => {
    await auditStatement(db, entry).run()
    await guardedAuditStatement(
      db,
      entry,
      'EXISTS (SELECT 1 FROM app_config WHERE id = 1 AND version = ?)',
      [7],
    ).run()
    const [plain, guarded] = await rows()
    expect(guarded).toEqual(plain)
    const row = auditRow(entry)
    expect(plain).toMatchObject({
      actor_email: row.actorEmail,
      subject_id: 't'.repeat(128),
      summary: 's'.repeat(500),
      detail_json: '{"truncated":true}',
      ip: 'i'.repeat(64),
      request_id: null,
    })
    expect(row.actorEmail).toHaveLength(254)
  })

  it('writes nothing when the condition fails', async () => {
    await guardedAuditStatement(
      db,
      entry,
      'EXISTS (SELECT 1 FROM app_config WHERE id = 1 AND version = ?)',
      [6],
    ).run()
    expect(await countRows(db, 'audit_log')).toBe(0)
  })

  it('binds numbered (?12 upwards) and plain placeholders after the audit values', async () => {
    await db.batch([
      guardedAuditStatement(
        db,
        { ...entry, summary: 'numbered' },
        'EXISTS (SELECT 1 FROM app_config WHERE id = ?12 AND version = ?13)',
        [1, 7],
      ),
      guardedAuditStatement(
        db,
        { ...entry, summary: 'plain' },
        'EXISTS (SELECT 1 FROM app_config WHERE id = ? AND version = ?)',
        [1, 7],
      ),
      guardedAuditStatement(
        db,
        { ...entry, summary: 'wrong id' },
        'EXISTS (SELECT 1 FROM app_config WHERE id = ? AND version = ?)',
        [2, 7],
      ),
    ])
    expect((await rows()).map((row) => row.summary)).toEqual(['numbered', 'plain'])
  })
})
