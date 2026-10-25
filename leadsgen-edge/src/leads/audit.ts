import type { SessionUser } from '../contracts/http'
import { AUDIT_COLUMNS, auditRow } from '../lib/audit'

export type RequestMeta = { at: number; ip: string | null; requestId: string }

export function actorLabel(user: Pick<SessionUser, 'email' | 'name'>): string {
  const name = user.name?.trim() ?? ''
  return name === '' ? user.email : name
}

// Placed before the delete in the same batch: it counts exactly the rows the guarded delete
// removes, and writes nothing when the delete is blocked by a running hunt or matches nothing.
const RESET_AUDIT_INSERT = `INSERT INTO audit_log (${AUDIT_COLUMNS})
SELECT ?1, 'user', ?2, ?3, 'outreach.reset', 'application', ?4, ?5 || pending.n || ' removed',
  json_object('removed', pending.n, 'slug', ?4), ?6, ?7
FROM (SELECT COUNT(*) AS n FROM applications WHERE (?8 IS NULL OR yc_slug = ?8)) AS pending
WHERE pending.n > 0 AND NOT EXISTS (SELECT 1 FROM hunt_runs WHERE active_slot = 1)`

export function resetAuditStatement(
  db: D1Database,
  user: SessionUser,
  slug: string | null,
  meta: RequestMeta,
): D1PreparedStatement {
  const target = slug === null ? 'the tracker' : slug
  const row = auditRow({
    at: meta.at,
    actor: { type: 'user', userId: user.id, email: user.email },
    action: 'outreach.reset',
    subjectType: 'application',
    subjectId: slug ?? undefined,
    summary: target,
    ip: meta.ip,
    requestId: meta.requestId,
  })
  return db.prepare(RESET_AUDIT_INSERT).bind(
    row.at,
    row.actorUserId,
    row.actorEmail,
    row.subjectId,
    // The removed count is appended in SQL; this prefix keeps the summary within its limit.
    `${actorLabel(user)} reset ${target}: `.slice(0, 450),
    row.ip,
    row.requestId,
    slug,
  )
}
