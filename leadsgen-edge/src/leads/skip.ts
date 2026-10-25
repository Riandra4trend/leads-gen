import type { SessionUser } from '../contracts/http'
import { guardedAuditStatement } from '../lib/audit'
import { legacy } from '../lib/errors'
import { actorLabel, type RequestMeta } from './audit'
import { APPLICATIONS_UPSERT_SQL } from './tracker-repo'
import { newApplicationFor, type Startup } from './types'

// The tracker upsert, except that it leaves an APPLIED row alone.
export const SKIP_UPSERT_SQL = `${APPLICATIONS_UPSERT_SQL}
WHERE applications.status <> 'APPLIED'`

const NOT_APPLIED_GUARD = `NOT EXISTS
  (SELECT 1 FROM applications WHERE yc_slug = ?12 AND status = 'APPLIED')`

// Rust records SKIPPED unconditionally; the edge refuses to overwrite an APPLIED row (D4), which
// would also drop it from today's send count. The check and the write are one batch, so a reviewed
// send that finalizes concurrently cannot be overwritten; the audit row shares the guard.
export async function skipStartup(
  db: D1Database,
  user: SessionUser,
  startup: Startup,
  meta: RequestMeta,
): Promise<void> {
  const entry = newApplicationFor(startup, null, 'SKIPPED')
  const [, upsert] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: meta.at,
        actor: { type: 'user', userId: user.id, email: user.email },
        action: 'outreach.skipped',
        subjectType: 'application',
        subjectId: startup.slug,
        summary: `${actorLabel(user)} skipped ${startup.name}`,
        ip: meta.ip,
        requestId: meta.requestId,
      },
      NOT_APPLIED_GUARD,
      [startup.slug],
    ),
    db
      .prepare(SKIP_UPSERT_SQL)
      .bind(entry.yc_slug, entry.company_name, entry.website, entry.contact_email, entry.status),
  ])
  if ((upsert.meta.changes ?? 0) === 0) {
    throw legacy.invalidInput(`${startup.name} was already applied to`)
  }
}
