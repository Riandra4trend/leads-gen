import { z } from 'zod'
import type { TTemplate } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import { auditStatement, guardedAuditStatement } from '../lib/audit'
import { isUniqueViolation } from '../lib/d1'
import { apiError } from '../lib/errors'
import { created, methodGuard, noContent, ok, readJson, readQuery } from '../lib/http'
import { pageMeta, pageRequest, type Paginated } from '../lib/pagination'
import { placeholdersIn } from '../lib/template'
import { isoFromMs } from '../lib/time'
import { actorOf, requireUser } from '../security/gate'
import {
  blankAsAbsent,
  displayName,
  LARGE_BODY_LIMIT,
  likePattern,
  notFound,
  orderQuery,
  pageQuery,
  pathParam,
  searchQuery,
  userRef,
} from './api-helpers'
import { quoted } from './audit'

type TemplateRow = {
  id: string
  name: string
  subject: string
  body: string
  version: number
  created_by: string | null
  updated_by: string | null
  created_at: number
  updated_at: number
  created_by_email: string | null
  created_by_name: string | null
  updated_by_email: string | null
  updated_by_name: string | null
}

const SELECT_TEMPLATE = `SELECT t.id, t.name, t.subject, t.body, t.version, t.created_by, t.updated_by,
  t.created_at, t.updated_at, cu.email AS created_by_email, cu.name AS created_by_name,
  uu.email AS updated_by_email, uu.name AS updated_by_name
FROM templates t
LEFT JOIN users cu ON cu.id = t.created_by
LEFT JOIN users uu ON uu.id = t.updated_by`

const SORT_COLUMNS = { name: 't.name COLLATE NOCASE', updated_at: 't.updated_at' } as const

export function templateVariables(subject: string, body: string): string[] {
  return [...new Set([...placeholdersIn(subject), ...placeholdersIn(body)])]
}

function toTemplate(row: TemplateRow): TTemplate {
  return {
    id: row.id,
    name: row.name,
    subject: row.subject,
    body: row.body,
    variables: templateVariables(row.subject, row.body),
    version: row.version,
    created_by: userRef(row.created_by, row.created_by_email, row.created_by_name),
    updated_by: userRef(row.updated_by, row.updated_by_email, row.updated_by_name),
    created_at: isoFromMs(row.created_at),
    updated_at: isoFromMs(row.updated_at),
  }
}

async function findTemplate(db: D1Database, id: string): Promise<TTemplate | null> {
  const row = await db.prepare(`${SELECT_TEMPLATE} WHERE t.id = ?1`).bind(id).first<TemplateRow>()
  return row === null ? null : toTemplate(row)
}

const templateFields = {
  name: z
    .string()
    .transform((value) => value.trim())
    .pipe(z.string().min(1, 'must not be blank').max(120)),
  subject: z.string().max(998),
  body: z.string().max(100_000),
}

const createSchema = z.object(templateFields)
const updateSchema = z.object({ ...templateFields, version: z.number().int().min(1) })

const listQuerySchema = z.object({
  q: searchQuery,
  sort: z.preprocess(blankAsAbsent, z.enum(['name', 'updated_at']).default('updated_at')),
  order: orderQuery,
  ...pageQuery,
})

// Template names are unique without regard to case (ux_templates_name).
async function batchUniqueName(
  db: D1Database,
  statements: D1PreparedStatement[],
  name: string,
): Promise<D1Result[]> {
  try {
    return await db.batch(statements)
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    throw apiError('duplicate', `a template named "${name}" already exists`, {
      fields: { name: 'already exists' },
    })
  }
}

async function listTemplates(c: AppContext): Promise<Response> {
  const query = readQuery(c, listQuerySchema, 'api')
  const request = pageRequest(query.page, query.per_page)
  const pattern = likePattern(query.q)
  const where =
    pattern === null ? '' : "WHERE (t.name LIKE ? ESCAPE '\\' OR t.subject LIKE ? ESCAPE '\\')"
  const params = pattern === null ? [] : [pattern, pattern]
  const order = `${SORT_COLUMNS[query.sort]} ${query.order === 'asc' ? 'ASC' : 'DESC'}, t.id DESC`
  const db = c.var.deps.db
  const [total, page] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM templates t ${where}`).bind(...params),
    db
      .prepare(`${SELECT_TEMPLATE} ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .bind(...params, request.perPage, request.offset),
  ])
  const body: Paginated<TTemplate> = {
    data: (page.results as TemplateRow[]).map(toTemplate),
    pagination: pageMeta(request, (total.results[0] as { total: number } | undefined)?.total ?? 0),
  }
  return ok(c, body)
}

async function getTemplate(c: AppContext): Promise<Response> {
  const template = await findTemplate(c.var.deps.db, pathParam(c, 'id'))
  if (template === null) notFound('template')
  return ok(c, template)
}

async function createTemplate(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const input = await readJson(c, createSchema, { mode: 'api', maxBytes: LARGE_BODY_LIMIT })
  const { deps } = c.var
  const id = deps.ids.newId('tpl')
  const now = deps.clock.now()
  await batchUniqueName(
    deps.db,
    [
      deps.db
        .prepare(
          `INSERT INTO templates (id, name, subject, body, version, created_by, updated_by, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5, ?6, ?6)`,
        )
        .bind(id, input.name, input.subject, input.body, user.id, now),
      auditStatement(deps.db, {
        at: now,
        actor: actorOf(c),
        action: 'settings.template_created',
        subjectType: 'template',
        subjectId: id,
        summary: `${displayName(user)} created the template ${quoted(input.name)}`,
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      }),
    ],
    input.name,
  )
  const template = await findTemplate(deps.db, id)
  if (template === null) notFound('template')
  return created(c, template)
}

async function updateTemplate(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const id = pathParam(c, 'id')
  const input = await readJson(c, updateSchema, { mode: 'api', maxBytes: LARGE_BODY_LIMIT })
  const { db, clock } = c.var.deps
  const now = clock.now()
  // The audit checks the version the update requires; a duplicate name rolls both back.
  const [, updated] = await batchUniqueName(
    db,
    [
      guardedAuditStatement(
        db,
        {
          at: now,
          actor: actorOf(c),
          action: 'settings.template_updated',
          subjectType: 'template',
          subjectId: id,
          summary: `${displayName(user)} updated the template ${quoted(input.name)}`,
          ip: c.var.clientIp,
          requestId: c.var.requestId,
        },
        'EXISTS (SELECT 1 FROM templates WHERE id = ? AND version = ?)',
        [id, input.version],
      ),
      db
        .prepare(
          `UPDATE templates SET name = ?1, subject = ?2, body = ?3, version = version + 1, updated_by = ?4,
             updated_at = ?5
           WHERE id = ?6 AND version = ?7`,
        )
        .bind(input.name, input.subject, input.body, user.id, now, id, input.version),
    ],
    input.name,
  )
  const template = await findTemplate(db, id)
  if (template === null) notFound('template')
  if ((updated.meta.changes ?? 0) === 0) {
    throw apiError('version_conflict', 'this template changed; reload and try again', {
      current_version: template.version,
    })
  }
  return ok(c, template)
}

async function deleteTemplate(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const id = pathParam(c, 'id')
  const { db, clock } = c.var.deps
  const existing = await findTemplate(db, id)
  if (existing === null) notFound('template')
  const now = clock.now()
  const [, removed] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'settings.template_deleted',
        subjectType: 'template',
        subjectId: id,
        summary: `${displayName(user)} deleted the template ${quoted(existing.name)}`,
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      'EXISTS (SELECT 1 FROM templates WHERE id = ?)',
      [id],
    ),
    db.prepare('DELETE FROM templates WHERE id = ?1').bind(id),
  ])
  if ((removed.meta.changes ?? 0) === 0) notFound('template')
  return noContent(c)
}

export function registerTemplateRoutes(router: AppHono): void {
  router.get('/api/mail/templates', listTemplates)
  router.post('/api/mail/templates', createTemplate)
  methodGuard(router, '/api/mail/templates', ['GET', 'POST'])
  router.get('/api/mail/templates/:id', getTemplate)
  router.put('/api/mail/templates/:id', updateTemplate)
  router.delete('/api/mail/templates/:id', deleteTemplate)
  methodGuard(router, '/api/mail/templates/:id', ['GET', 'PUT', 'DELETE'])
}
