import { pageMeta, type Paginated } from '../lib/pagination'
import type { ApplicationRepository } from './ports'
import { rustTrim } from './text'
import type {
  Application,
  ApplicationQuery,
  ApplicationSort,
  ApplicationStatus,
  NewApplication,
  StatusSummary,
} from './types'

export const APPLICATIONS_UPSERT_SQL = `INSERT INTO applications (yc_slug, company_name, website, contact_email, status) VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (yc_slug) DO UPDATE SET company_name = excluded.company_name, website = excluded.website,
  contact_email = excluded.contact_email, status = excluded.status, applied_at = CURRENT_TIMESTAMP`

export const APPLICATIONS_COUNT_APPLIED_TODAY_SQL = `SELECT COUNT(*) AS n FROM applications WHERE status = 'APPLIED' AND date(applied_at) = ?1`

export const APPLICATIONS_RESET_SQL = `DELETE FROM applications
WHERE (?1 IS NULL OR yc_slug = ?1)
  AND NOT EXISTS (SELECT 1 FROM hunt_runs WHERE active_slot = 1)`

const COLUMNS = 'id, yc_slug, company_name, website, contact_email, status, applied_at'

const FIND_SQL = `SELECT ${COLUMNS} FROM applications WHERE yc_slug = ?1`
const EXISTS_SQL = 'SELECT 1 AS found FROM applications WHERE yc_slug = ?1'
const LIST_SQL = `SELECT ${COLUMNS}
FROM applications
WHERE ?1 IS NULL OR status = ?1
ORDER BY applied_at DESC, id DESC`
const SUMMARY_SQL = `SELECT COUNT(*) AS total,
  COALESCE(SUM(status = 'APPLIED'), 0) AS applied,
  COALESCE(SUM(status = 'SKIPPED'), 0) AS skipped,
  COALESCE(SUM(status = 'FAILED_NO_CONTACT'), 0) AS failed_no_contact
FROM applications`
const ACTIVE_HUNT_SQL = 'SELECT 1 AS active FROM hunt_runs WHERE active_slot = 1'

const SORT_COLUMNS: Record<ApplicationSort, string> = {
  applied_at: 'applied_at',
  company_name: 'company_name COLLATE NOCASE',
  status: 'status',
}

function likePattern(search: string): string {
  const escaped = search.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')
  return `%${escaped}%`
}

export function upsertStatement(db: D1Database, entry: NewApplication): D1PreparedStatement {
  return db
    .prepare(APPLICATIONS_UPSERT_SQL)
    .bind(entry.yc_slug, entry.company_name, entry.website, entry.contact_email, entry.status)
}

export function resetStatement(db: D1Database, slug: string | null): D1PreparedStatement {
  return db.prepare(APPLICATIONS_RESET_SQL).bind(slug)
}

export type TrackerRepo = ApplicationRepository & {
  listPage(query: ApplicationQuery): Promise<Paginated<Application>>
  summary(): Promise<StatusSummary>
  huntActive(): Promise<boolean>
}

export function trackerRepo(db: D1Database): TrackerRepo {
  return {
    find: (slug) => db.prepare(FIND_SQL).bind(slug).first<Application>(),
    exists: async (slug) => (await db.prepare(EXISTS_SQL).bind(slug).first()) !== null,
    record: async (entry) => {
      await upsertStatement(db, entry).run()
    },
    list: async (status: ApplicationStatus | null) =>
      (await db.prepare(LIST_SQL).bind(status).all<Application>()).results,
    // The Rust list_page query: whitelisted ORDER BY, LIKE with `\` escapes, id DESC tie-break.
    listPage: async (query) => {
      const conditions: string[] = []
      const values: (string | number)[] = []
      if (query.status !== null) {
        conditions.push('status = ?')
        values.push(query.status)
      }
      const search = query.search === null ? '' : rustTrim(query.search)
      if (search !== '') {
        conditions.push(
          "(company_name LIKE ? ESCAPE '\\' OR yc_slug LIKE ? ESCAPE '\\' OR contact_email LIKE ? ESCAPE '\\')",
        )
        const pattern = likePattern(search)
        values.push(pattern, pattern, pattern)
      }
      const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`
      const direction = query.direction === 'asc' ? 'ASC' : 'DESC'
      const [totalResult, pageResult] = await db.batch([
        db.prepare(`SELECT COUNT(*) AS total FROM applications ${where}`).bind(...values),
        db
          .prepare(
            `SELECT ${COLUMNS} FROM applications ${where}
             ORDER BY ${SORT_COLUMNS[query.sort]} ${direction}, id DESC
             LIMIT ? OFFSET ?`,
          )
          .bind(...values, query.page.perPage, query.page.offset),
      ])
      const total = (totalResult.results[0] as { total: number } | undefined)?.total ?? 0
      return {
        data: pageResult.results as Application[],
        pagination: pageMeta(query.page, total),
      }
    },
    summary: async () =>
      (await db.prepare(SUMMARY_SQL).first<StatusSummary>()) ?? {
        total: 0,
        applied: 0,
        skipped: 0,
        failed_no_contact: 0,
      },
    countAppliedToday: async (day) =>
      (await db.prepare(APPLICATIONS_COUNT_APPLIED_TODAY_SQL).bind(day).first<{ n: number }>())
        ?.n ?? 0,
    reset: async (slug) => (await resetStatement(db, slug).run()).meta.changes ?? 0,
    huntActive: async () => (await db.prepare(ACTIVE_HUNT_SQL).first()) !== null,
  }
}
