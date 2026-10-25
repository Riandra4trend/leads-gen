import { z } from 'zod'
import type { TIdentity } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import type { IdentityOption } from '../contracts/mail'
import { auditStatement, guardedAuditStatement } from '../lib/audit'
import { isUniqueViolation } from '../lib/d1'
import { apiError } from '../lib/errors'
import { created, methodGuard, noContent, ok, readJson } from '../lib/http'
import { isoFromMs } from '../lib/time'
import { actorOf, requireUser } from '../security/gate'
import { displayName, notFound, pathParam } from './api-helpers'
import { cleanDisplayName, FROM_NAME_MAX, senderProblem } from './addresses'

const SIGNATURE_MAX = 2000

type IdentityRow = {
  id: string
  address: string
  display_name: string | null
  signature: string
  is_default: number
  created_at: number
  updated_at: number
}

const SELECT_IDENTITY = `SELECT id, address, display_name, signature, is_default, created_at, updated_at
FROM identities`

// Before inserting a new default: a failed insert rolls the whole batch back.
const UNSET_DEFAULT_SQL = `UPDATE identities SET is_default = 0, updated_at = ?1 WHERE is_default = 1 AND id <> ?2`

// Before promoting an existing identity: a deleted target must not clear the current default.
const UNSET_DEFAULT_FOR_SQL = `UPDATE identities SET is_default = 0, updated_at = ?1
WHERE is_default = 1 AND id <> ?2 AND EXISTS (SELECT 1 FROM identities WHERE id = ?2)`

function toIdentity(row: IdentityRow): TIdentity {
  return {
    id: row.id,
    address: row.address,
    display_name: row.display_name,
    signature: row.signature,
    is_default: row.is_default === 1,
    created_at: isoFromMs(row.created_at),
    updated_at: isoFromMs(row.updated_at),
  }
}

export async function listIdentityOptions(db: D1Database): Promise<IdentityOption[]> {
  const { results } = await db
    .prepare(
      'SELECT id, address, display_name, is_default FROM identities ORDER BY is_default DESC, address',
    )
    .run<{ id: string; address: string; display_name: string | null; is_default: number }>()
  return results.map((row) => ({
    id: row.id,
    address: row.address,
    display_name: row.display_name,
    is_default: row.is_default === 1,
  }))
}

export async function findIdentity(db: D1Database, id: string): Promise<TIdentity | null> {
  const row = await db.prepare(`${SELECT_IDENTITY} WHERE id = ?1`).bind(id).first<IdentityRow>()
  return row === null ? null : toIdentity(row)
}

const displayNameField = z
  .string()
  .max(200)
  .nullable()
  .transform((value, ctx) => {
    const cleaned = cleanDisplayName(value)
    if (cleaned !== null && cleaned.length > FROM_NAME_MAX) {
      ctx.addIssue({ code: 'custom', message: `must be at most ${FROM_NAME_MAX} characters` })
      return z.NEVER
    }
    return cleaned
  })

const createSchema = z.object({
  address: z.string().max(254),
  display_name: displayNameField.optional(),
  signature: z.string().max(SIGNATURE_MAX).optional(),
  is_default: z.boolean().optional(),
})

const updateSchema = z.object({
  display_name: displayNameField.optional(),
  signature: z.string().max(SIGNATURE_MAX).optional(),
  is_default: z.boolean().optional(),
})

async function listIdentities(c: AppContext): Promise<Response> {
  const { results } = await c.var.deps.db
    .prepare(`${SELECT_IDENTITY} ORDER BY address`)
    .run<IdentityRow>()
  return ok(c, { data: results.map(toIdentity) })
}

async function createIdentity(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const input = await readJson(c, createSchema, { mode: 'api' })
  const { deps } = c.var
  const address = input.address.trim().toLowerCase()
  const problem = senderProblem(address, deps.config.senderDomains)
  if (problem !== null) {
    throw apiError('validation_failed', `address ${problem}`, { fields: { address: problem } })
  }
  const id = deps.ids.newId('idn')
  const now = deps.clock.now()
  const isDefault = input.is_default === true
  const db = deps.db
  const statements = [
    ...(isDefault ? [db.prepare(UNSET_DEFAULT_SQL).bind(now, id)] : []),
    db
      .prepare(
        `INSERT INTO identities (id, address, display_name, signature, is_default, created_by, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)`,
      )
      .bind(
        id,
        address,
        input.display_name ?? null,
        input.signature ?? '',
        isDefault ? 1 : 0,
        user.id,
        now,
      ),
    auditStatement(db, {
      at: now,
      actor: actorOf(c),
      action: 'settings.identity_created',
      subjectType: 'identity',
      subjectId: id,
      summary: `${displayName(user)} added the identity ${address}`,
      detail: { address, is_default: isDefault },
      ip: c.var.clientIp,
      requestId: c.var.requestId,
    }),
  ]
  try {
    await db.batch(statements)
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw apiError('duplicate', `${address} is already an identity`, {
        fields: { address: 'already exists' },
      })
    }
    throw error
  }
  const identity = await findIdentity(db, id)
  if (identity === null) notFound('identity')
  return created(c, identity)
}

async function updateIdentity(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const id = pathParam(c, 'id')
  const input = await readJson(c, updateSchema, { mode: 'api' })
  const { db, clock } = c.var.deps
  const existing = await findIdentity(db, id)
  if (existing === null) notFound('identity')
  const now = clock.now()
  const sets: string[] = []
  const params: (string | number | null)[] = []
  if (input.display_name !== undefined) {
    sets.push('display_name = ?')
    params.push(input.display_name)
  }
  if (input.signature !== undefined) {
    sets.push('signature = ?')
    params.push(input.signature)
  }
  if (input.is_default !== undefined) {
    sets.push('is_default = ?')
    params.push(input.is_default ? 1 : 0)
  }
  if (sets.length > 0) {
    const results = await db.batch([
      ...(input.is_default === true ? [db.prepare(UNSET_DEFAULT_FOR_SQL).bind(now, id)] : []),
      guardedAuditStatement(
        db,
        {
          at: now,
          actor: actorOf(c),
          action: 'settings.identity_updated',
          subjectType: 'identity',
          subjectId: id,
          summary: `${displayName(user)} updated the identity ${existing.address}`,
          detail: { fields: Object.keys(input) },
          ip: c.var.clientIp,
          requestId: c.var.requestId,
        },
        'EXISTS (SELECT 1 FROM identities WHERE id = ?)',
        [id],
      ),
      db
        .prepare(`UPDATE identities SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`)
        .bind(...params, now, id),
    ])
    if ((results[results.length - 1].meta.changes ?? 0) === 0) notFound('identity')
  }
  const identity = await findIdentity(db, id)
  if (identity === null) notFound('identity')
  return ok(c, identity)
}

async function deleteIdentity(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const id = pathParam(c, 'id')
  const { db, clock } = c.var.deps
  const existing = await findIdentity(db, id)
  if (existing === null) notFound('identity')
  const now = clock.now()
  const [, removed] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'settings.identity_deleted',
        subjectType: 'identity',
        subjectId: id,
        summary: `${displayName(user)} removed the identity ${existing.address}`,
        detail: { address: existing.address },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      'EXISTS (SELECT 1 FROM identities WHERE id = ?)',
      [id],
    ),
    db.prepare('DELETE FROM identities WHERE id = ?1').bind(id),
  ])
  if ((removed.meta.changes ?? 0) === 0) notFound('identity')
  return noContent(c)
}

export function registerIdentityRoutes(router: AppHono): void {
  router.get('/api/mail/identities', listIdentities)
  router.post('/api/mail/identities', createIdentity)
  methodGuard(router, '/api/mail/identities', ['GET', 'POST'])
  router.patch('/api/mail/identities/:id', updateIdentity)
  router.delete('/api/mail/identities/:id', deleteIdentity)
  methodGuard(router, '/api/mail/identities/:id', ['PATCH', 'DELETE'])
}
