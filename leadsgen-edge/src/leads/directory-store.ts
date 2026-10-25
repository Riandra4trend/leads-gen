import type { BaseDeps } from '../deps'
import type { Budget } from '../lib/budget'
import { chunkRows } from '../lib/d1'
import { legacy, LegacyError } from '../lib/errors'
import { pageMeta } from '../lib/pagination'
import { DAY_MS } from '../lib/time'
import { parseBatches } from './batch-slug'
import {
  BATCH_MAX_BYTES,
  batchUrl,
  fetchDirectory,
  META_MAX_BYTES,
  META_URL,
  type DirectoryFetch,
} from './directory-client'
import { directoryRows, type DirectoryRow } from './directory-parse'
import { rustTrim } from './text'
import type {
  ApplicationStatus,
  BatchInfo,
  ExploreQuery,
  ExploreResult,
  Startup,
  TeamSizeRange,
} from './types'

export type DirectoryDeps = Pick<BaseDeps, 'db' | 'fetch' | 'random' | 'log' | 'config'>

export const DIRECTORY_STALE_MAX_MS = 7 * DAY_MS
export const MAX_INDUSTRY_TOKENS = 20

const SYNC_READ_SQL = 'SELECT synced_at FROM directory_syncs WHERE key = ?1'
const SYNC_UPSERT_SQL = `INSERT INTO directory_syncs (key, synced_at, item_count) VALUES (?1, ?2, ?3)
ON CONFLICT (key) DO UPDATE SET synced_at = excluded.synced_at, item_count = excluded.item_count`
const BATCHES_READ_SQL = 'SELECT slug, name, count FROM yc_batches ORDER BY sort_index'
const BATCHES_CLEAR_SQL = 'DELETE FROM yc_batches'
const COMPANIES_CLEAR_SQL = 'DELETE FROM yc_companies WHERE batch_slug = ?1'
const BATCH_COLUMNS = ['slug', 'name', 'count', 'sort_index'] as const
const COMPANY_COLUMNS = [
  'batch_slug',
  'source_index',
  'slug',
  'team_size',
  'name_lower',
  'industry_haystack',
  'search_text',
  'startup_json',
] as const

type Value = string | number | null

function insertStatement(
  db: D1Database,
  table: string,
  columns: readonly string[],
  rows: Value[][],
): D1PreparedStatement {
  const placeholders = rows
    .map((_, row) => {
      const first = row * columns.length
      return `(${columns.map((__, column) => `?${first + column + 1}`).join(', ')})`
    })
    .join(', ')
  return db
    .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ${placeholders}`)
    .bind(...rows.flat())
}

function syncUpsert(db: D1Database, key: string, now: number, count: number): D1PreparedStatement {
  return db.prepare(SYNC_UPSERT_SQL).bind(key, now, count)
}

async function syncedAt(db: D1Database, key: string): Promise<number | null> {
  const row = await db.prepare(SYNC_READ_SQL).bind(key).first<{ synced_at: number }>()
  return row?.synced_at ?? null
}

export async function readBatches(db: D1Database): Promise<BatchInfo[]> {
  return (await db.prepare(BATCHES_READ_SQL).all<BatchInfo>()).results
}

export function storeBatchesStatements(
  db: D1Database,
  batches: readonly BatchInfo[],
  now: number,
): D1PreparedStatement[] {
  const rows = batches.map((batch, index): Value[] => [batch.slug, batch.name, batch.count, index])
  return [
    db.prepare(BATCHES_CLEAR_SQL),
    ...chunkRows(rows, BATCH_COLUMNS.length).map((chunk) =>
      insertStatement(db, 'yc_batches', BATCH_COLUMNS, chunk),
    ),
    syncUpsert(db, 'meta', now, batches.length),
  ]
}

// Replaces a batch atomically: one D1 batch deletes the old rows, inserts the new ones in chunks of
// 12 rows (8 columns, under D1's 100 bound parameters) and stamps the sync time.
export function storeCompaniesStatements(
  db: D1Database,
  slug: string,
  companies: readonly DirectoryRow[],
  now: number,
): D1PreparedStatement[] {
  const rows = companies.map((row, index): Value[] => [
    slug,
    index,
    row.startup.slug,
    row.teamSize,
    row.nameLower,
    row.industryHaystack,
    row.searchText,
    JSON.stringify(row.startup),
  ])
  return [
    db.prepare(COMPANIES_CLEAR_SQL).bind(slug),
    ...chunkRows(rows, COMPANY_COLUMNS.length).map((chunk) =>
      insertStatement(db, 'yc_companies', COMPANY_COLUMNS, chunk),
    ),
    syncUpsert(db, `batch:${slug}`, now, companies.length),
  ]
}

function isFresh(synced: number | null, deps: DirectoryDeps, now: number): boolean {
  return synced !== null && synced > now - deps.config.directoryTtlMs
}

function servesStale(synced: number | null, now: number): boolean {
  return synced !== null && synced > now - DIRECTORY_STALE_MAX_MS
}

function payloadOf(
  result: DirectoryFetch,
  maxBytes: number,
  label: string,
  notFound?: string,
): string {
  if (!result.ok) {
    throw legacy.directory(result.notFound && notFound !== undefined ? notFound : result.message)
  }
  if (result.truncated) {
    throw legacy.directory(`unexpected ${label} payload: response exceeds ${maxBytes} bytes`)
  }
  return result.text
}

async function refreshOrStale<T>(
  deps: DirectoryDeps,
  key: string,
  synced: number | null,
  now: number,
  refresh: () => Promise<T>,
  stale: () => Promise<T>,
): Promise<T> {
  try {
    return await refresh()
  } catch (error) {
    if (!(error instanceof LegacyError) || !servesStale(synced, now)) throw error
    deps.log.warn('directory.stale_served', { key, synced_at: synced, error: error.message })
    return stale()
  }
}

export async function ensureMeta(
  deps: DirectoryDeps,
  budget: Budget,
  now: number,
): Promise<BatchInfo[]> {
  const synced = await syncedAt(deps.db, 'meta')
  if (isFresh(synced, deps, now)) return readBatches(deps.db)
  return refreshOrStale(
    deps,
    'meta',
    synced,
    now,
    async () => {
      const result = await fetchDirectory(deps, budget, META_URL, META_MAX_BYTES)
      const batches = parseBatches(payloadOf(result, META_MAX_BYTES, 'YC meta'))
      await deps.db.batch(storeBatchesStatements(deps.db, batches, now))
      return batches
    },
    () => readBatches(deps.db),
  )
}

export async function ensureBatch(
  deps: DirectoryDeps,
  budget: Budget,
  slug: string,
  rawInput: string,
  now: number,
): Promise<void> {
  const key = `batch:${slug}`
  const synced = await syncedAt(deps.db, key)
  if (isFresh(synced, deps, now)) return
  await refreshOrStale(
    deps,
    key,
    synced,
    now,
    async () => {
      const result = await fetchDirectory(deps, budget, batchUrl(slug), BATCH_MAX_BYTES)
      const text = payloadOf(
        result,
        BATCH_MAX_BYTES,
        'YC directory',
        `batch \`${rawInput}\` not found`,
      )
      await deps.db.batch(storeCompaniesStatements(deps.db, slug, directoryRows(text), now))
    },
    async () => {},
  )
}

const EXPLORE_ORDER = {
  none: 'c.source_index',
  'name:asc': 'c.name_lower, c.source_index',
  'name:desc': 'c.name_lower DESC, c.source_index',
  'team_size:asc': 'c.team_size, c.source_index',
  'team_size:desc': 'c.team_size DESC, c.source_index',
} as const

export type ExploreOrder = keyof typeof EXPLORE_ORDER

const FROM_COMPANIES = 'FROM yc_companies c LEFT JOIN applications a ON a.yc_slug = c.slug'

function filterClause(tokenCount: number): string {
  const industry = Array.from(
    { length: tokenCount },
    (_, index) => ` AND instr(c.industry_haystack, ?${4 + index}) > 0`,
  )
  return `c.batch_slug = ?1 AND c.team_size BETWEEN ?2 AND ?3${industry.join('')}`
}

type ExploreRow = { startup_json: string; status: ApplicationStatus | null }

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) if (text.charCodeAt(i) < 0x20) return true
  return false
}

export type ExploreSql = { totals: string; visibleTotal: string; page: string }

// The validated explore statements with one `instr` filter per industry token bound right after
// ?3, then the hide flag, the needle, LIMIT and OFFSET. Column and direction come from a whitelist.
export function exploreSql(tokenCount: number, order: ExploreOrder): ExploreSql {
  const filters = filterClause(tokenCount)
  const hide = `?${4 + tokenCount}`
  const needle = `?${5 + tokenCount}`
  const visible = `${filters}
  AND (${hide} = 0 OR a.status IS NULL) AND (${needle} IS NULL OR instr(c.search_text, ${needle}) > 0)`
  return {
    totals: `SELECT COUNT(*) AS batch_total, COUNT(a.status) AS tracked
${FROM_COMPANIES}
WHERE ${filters}`,
    visibleTotal: `SELECT COUNT(*) AS total
${FROM_COMPANIES}
WHERE ${visible}`,
    page: `SELECT c.startup_json, a.status
${FROM_COMPANIES}
WHERE ${visible}
ORDER BY ${EXPLORE_ORDER[order]}
LIMIT ?${6 + tokenCount} OFFSET ?${7 + tokenCount}`,
  }
}

// Three statements with identical filters in one D1 batch. Ties keep source order in both
// directions, like Rust's stable sort; SQLite's BINARY collation orders like Rust strings.
export async function exploreBatch(
  db: D1Database,
  slug: string,
  range: TeamSizeRange,
  tokens: readonly string[],
  query: ExploreQuery,
): Promise<ExploreResult> {
  const sql = exploreSql(
    tokens.length,
    query.sort === null ? 'none' : `${query.sort}:${query.direction}`,
  )
  const base: Value[] = [slug, range.min, range.max, ...tokens]
  const search = query.search === null ? '' : rustTrim(query.search).toLowerCase()
  const visibleParams: Value[] = [
    ...base,
    query.hideContacted ? 1 : 0,
    search === '' ? null : search,
  ]

  const totals = db.prepare(sql.totals).bind(...base)
  // A needle with a control character matches nothing (no Rust field contains one), and the
  // separator inside search_text is a control character.
  if (hasControlCharacter(search)) {
    const counts = await totals.first<{ batch_total: number; tracked: number }>()
    return {
      data: [],
      pagination: pageMeta(query.page, 0),
      batch_total: counts?.batch_total ?? 0,
      tracked: counts?.tracked ?? 0,
    }
  }
  const [totalsResult, visibleResult, pageResult] = await db.batch([
    totals,
    db.prepare(sql.visibleTotal).bind(...visibleParams),
    db.prepare(sql.page).bind(...visibleParams, query.page.perPage, query.page.offset),
  ])
  const counts = totalsResult.results[0] as { batch_total: number; tracked: number } | undefined
  const total = (visibleResult.results[0] as { total: number } | undefined)?.total ?? 0
  return {
    data: (pageResult.results as ExploreRow[]).map((row) => ({
      startup: JSON.parse(row.startup_json) as Startup,
      status: row.status,
    })),
    pagination: pageMeta(query.page, total),
    batch_total: counts?.batch_total ?? 0,
    tracked: counts?.tracked ?? 0,
  }
}

// The hunt reuses the explore filters (no search, no hide) in source order.
export async function huntCandidates(
  db: D1Database,
  slug: string,
  range: TeamSizeRange,
  tokens: readonly string[],
): Promise<Startup[]> {
  const result = await db
    .prepare(
      `SELECT c.startup_json FROM yc_companies c WHERE ${filterClause(tokens.length)} ORDER BY c.source_index`,
    )
    .bind(slug, range.min, range.max, ...tokens)
    .all<{ startup_json: string }>()
  return result.results.map((row) => JSON.parse(row.startup_json) as Startup)
}
