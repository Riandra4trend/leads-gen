import { z } from 'zod'
import type { TSuppression } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import { auditStatement, guardedAuditStatement } from '../lib/audit'
import { isUniqueViolation } from '../lib/d1'
import { isEmailAddress } from '../lib/email-address'
import { apiError } from '../lib/errors'
import { created, methodGuard, noContent, ok, readJson, readQuery } from '../lib/http'
import { pageMeta, pageRequest, type Paginated } from '../lib/pagination'
import { isoFromMs } from '../lib/time'
import { actorOf, requireUser } from '../security/gate'
import {
  blankAsAbsent,
  displayName,
  likePattern,
  notFound,
  pageQuery,
  pathParam,
  searchQuery,
  userRef,
} from './api-helpers'

export const SUPPRESSED_AMONG_SQL = `SELECT address FROM suppressions
WHERE address IN (SELECT value FROM json_each(?1)) OR address IN (SELECT value FROM json_each(?2))`

const SUPPRESSION_REASONS = ['manual', 'bounce', 'complaint', 'provider'] as const
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/

type SuppressionRow = {
  address: string
  reason: TSuppression['reason']
  detail: string | null
  source_message_id: string | null
  created_by: string | null
  created_at: number
  user_email: string | null
  user_name: string | null
}

const SELECT_SUPPRESSION = `SELECT s.address, s.reason, s.detail, s.source_message_id, s.created_by, s.created_at,
  u.email AS user_email, u.name AS user_name
FROM suppressions s LEFT JOIN users u ON u.id = s.created_by`

function domainPart(address: string): string | null {
  const at = address.indexOf('@')
  return at === -1 ? null : address.slice(at)
}

// Which of these addresses are suppressed, either exactly or through an '@domain' entry.
export async function suppressedAmong(db: D1Database, addresses: string[]): Promise<string[]> {
  const normalized = [...new Set(addresses.map((address) => address.trim().toLowerCase()))]
  if (normalized.length === 0) return []
  const domains = [...new Set(normalized.map(domainPart).filter((domain) => domain !== null))]
  const { results } = await db
    .prepare(SUPPRESSED_AMONG_SQL)
    .bind(JSON.stringify(normalized), JSON.stringify(domains))
    .run<{ address: string }>()
  const hits = new Set(results.map((row) => row.address))
  return addresses.filter((address) => {
    const lower = address.trim().toLowerCase()
    const domain = domainPart(lower)
    return hits.has(lower) || (domain !== null && hits.has(domain))
  })
}

export function normalizeSuppressionAddress(input: string): string | null {
  const address = input.trim().toLowerCase()
  if (address.length < 3 || address.length > 254) return null
  if (address.startsWith('@')) return HOSTNAME.test(address.slice(1)) ? address : null
  return isEmailAddress(address) ? address : null
}

function toSuppression(row: SuppressionRow): TSuppression {
  return {
    address: row.address,
    reason: row.reason,
    detail: row.detail,
    source_message_id: row.source_message_id,
    created_by: userRef(row.created_by, row.user_email, row.user_name),
    created_at: isoFromMs(row.created_at),
  }
}

const listQuerySchema = z.object({
  q: searchQuery,
  reason: z.preprocess(blankAsAbsent, z.enum(SUPPRESSION_REASONS).optional()),
  ...pageQuery,
})

const createSchema = z.object({
  address: z.string().max(254),
  detail: z.string().max(500).nullable().optional(),
})

async function listSuppressions(c: AppContext): Promise<Response> {
  const query = readQuery(c, listQuerySchema, 'api')
  const request = pageRequest(query.page, query.per_page)
  const conditions: string[] = []
  const params: (string | number)[] = []
  const pattern = likePattern(query.q)
  if (pattern !== null) {
    conditions.push("s.address LIKE ? ESCAPE '\\'")
    params.push(pattern)
  }
  if (query.reason !== undefined) {
    conditions.push('s.reason = ?')
    params.push(query.reason)
  }
  const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`
  const db = c.var.deps.db
  const [total, page] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM suppressions s ${where}`).bind(...params),
    db
      .prepare(
        `${SELECT_SUPPRESSION} ${where} ORDER BY s.created_at DESC, s.address DESC LIMIT ? OFFSET ?`,
      )
      .bind(...params, request.perPage, request.offset),
  ])
  const body: Paginated<TSuppression> = {
    data: (page.results as SuppressionRow[]).map(toSuppression),
    pagination: pageMeta(request, (total.results[0] as { total: number } | undefined)?.total ?? 0),
  }
  return ok(c, body)
}

async function addSuppression(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const input = await readJson(c, createSchema, { mode: 'api' })
  const address = normalizeSuppressionAddress(input.address)
  if (address === null) {
    throw apiError('validation_failed', 'enter an email address or @domain', {
      fields: { address: 'must be an email address or @domain' },
    })
  }
  const { db, clock } = c.var.deps
  const now = clock.now()
  const detail = input.detail?.trim() || null
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO suppressions (address, reason, detail, source_message_id, created_by, created_at)
           VALUES (?1, 'manual', ?2, NULL, ?3, ?4)`,
        )
        .bind(address, detail, user.id, now),
      auditStatement(db, {
        at: now,
        actor: actorOf(c),
        action: 'settings.suppression_added',
        subjectType: 'suppression',
        subjectId: address,
        summary: `${displayName(user)} suppressed ${address}`,
        detail: { reason: 'manual' },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      }),
    ])
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw apiError('duplicate', `${address} is already suppressed`, { address })
    }
    throw error
  }
  const row = await db
    .prepare(`${SELECT_SUPPRESSION} WHERE s.address = ?1`)
    .bind(address)
    .first<SuppressionRow>()
  if (row === null) notFound('suppression')
  return created(c, toSuppression(row))
}

async function removeSuppression(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const address = pathParam(c, 'address').trim().toLowerCase()
  const { db, clock } = c.var.deps
  const existing = await db
    .prepare('SELECT reason FROM suppressions WHERE address = ?1')
    .bind(address)
    .first<{ reason: string }>()
  if (existing === null) notFound('suppression')
  const now = clock.now()
  const [, removed] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'settings.suppression_removed',
        subjectType: 'suppression',
        subjectId: address,
        summary: `${displayName(user)} removed ${address} from suppressions (was ${existing.reason})`,
        detail: { reason: existing.reason },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      'EXISTS (SELECT 1 FROM suppressions WHERE address = ?)',
      [address],
    ),
    db.prepare('DELETE FROM suppressions WHERE address = ?1').bind(address),
  ])
  if ((removed.meta.changes ?? 0) === 0) notFound('suppression')
  return noContent(c)
}

export function registerSuppressionRoutes(router: AppHono): void {
  router.get('/api/mail/suppressions', listSuppressions)
  router.post('/api/mail/suppressions', addSuppression)
  methodGuard(router, '/api/mail/suppressions', ['GET', 'POST'])
  router.delete('/api/mail/suppressions/:address', removeSuppression)
  methodGuard(router, '/api/mail/suppressions/:address', ['DELETE'])
}
