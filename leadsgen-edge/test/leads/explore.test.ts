import { env } from 'cloudflare:workers'
import { beforeAll, describe, expect, it } from 'vitest'
import { directoryRows, filterCompanies, industryTokens } from '../../src/leads/directory-parse'
import { exploreBatch, storeCompaniesStatements } from '../../src/leads/directory-store'
import { compareCodePoints, rustTrim } from '../../src/leads/text'
import type {
  ApplicationStatus,
  DirectoryEntry,
  ExploreQuery,
  ExploreResult,
  ExploreSort,
  HuntCriteria,
  SortDirection,
  Startup,
} from '../../src/leads/types'
import { pageRequest, slicePage } from '../../src/lib/pagination'
import { resetDb } from '../support/db'
import { seededRandom } from '../support/random'
import batchJson from '../fixtures/leads/batch.json?raw'

// An in-memory reference of leads-behavior.md 1.6 (Rust HuntUseCase::explore over a directory list).
function referenceExplore(
  startups: Startup[],
  statuses: Map<string, ApplicationStatus>,
  query: ExploreQuery,
): ExploreResult {
  const entries: DirectoryEntry[] = startups.map((startup) => ({
    startup,
    status: statuses.get(startup.slug) ?? null,
  }))
  const tracked = entries.filter((entry) => entry.status !== null).length
  const needle = query.search === null ? '' : rustTrim(query.search).toLowerCase()
  const visible = entries
    .filter((entry) => !query.hideContacted || entry.status === null)
    .filter((entry) => {
      if (needle === '') return true
      const { name, one_liner, slug, industries, tags } = entry.startup
      return [name, one_liner, slug, ...industries, ...tags].some((field) =>
        field.toLowerCase().includes(needle),
      )
    })
  if (query.sort !== null) {
    const sort = query.sort
    const compare = (left: DirectoryEntry, right: DirectoryEntry) =>
      sort === 'name'
        ? compareCodePoints(left.startup.name.toLowerCase(), right.startup.name.toLowerCase())
        : (left.startup.team_size ?? 0) - (right.startup.team_size ?? 0)
    visible.sort((left, right) =>
      query.direction === 'asc' ? compare(left, right) : compare(right, left),
    )
  }
  return { ...slicePage(visible, query.page), batch_total: entries.length, tracked }
}

const NAMES = [
  'Alpha',
  'alpha',
  'ALPHA',
  'Émile',
  'émile',
  'Zeta',
  'zeta labs',
  'Ångström',
  '日本 AI',
  '𝔄lpha',
  'Ｗide',
  'beta_100%',
  'Mail Co',
  'Ledger',
]
const INDUSTRIES = ['Fintech', 'B2B', 'Email', 'AI', 'Developer Tools', 'Education', 'Fin', 'Tech']

function generatedCompanies(count: number): unknown[] {
  const random = seededRandom(42)
  const pickOne = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]
  return Array.from({ length: count }, (_, index) => ({
    id: index,
    slug: `co-${index}`,
    name: pickOne(NAMES),
    website: random() < 0.8 ? `https://co${index}.example.org` : null,
    team_size: random() < 0.1 ? null : 1 + Math.floor(random() * 12),
    industry: random() < 0.5 ? pickOne(INDUSTRIES) : null,
    subindustry: random() < 0.3 ? `${pickOne(INDUSTRIES)} -> ${pickOne(INDUSTRIES)}` : null,
    industries: random() < 0.7 ? [pickOne(INDUSTRIES)] : [],
    tags: random() < 0.6 ? [pickOne(INDUSTRIES), pickOne(['SaaS', 'Payments', 'Robots'])] : [],
    status: pickOne(['Active', 'active', 'Inactive', 'Acquired', null]),
    one_liner: pickOne(['AI for email', 'Robots that pay', 'Ledgers', '', 'Tutoring']),
    long_description: 'Secretword appears only in the description.',
  }))
}

const RAW = JSON.stringify([...(JSON.parse(batchJson) as unknown[]), ...generatedCompanies(160)])

const STATUSES: [string, ApplicationStatus][] = [
  ['ledgerly', 'APPLIED'],
  ['co-3', 'SKIPPED'],
  ['co-10', 'FAILED_NO_CONTACT'],
  ['co-11', 'APPLIED'],
  ['co-57', 'SKIPPED'],
  ['co-90', 'APPLIED'],
]

function criteria(industry: string | null, min = 1, max = 10): HuntCriteria {
  return { batch: 'W24', team_size: { min, max }, industry, limit: null, dry_run: true }
}

describe('explore SQL against the in-memory Rust reference', () => {
  beforeAll(async () => {
    const db = env.DB
    await resetDb(db)
    await db.batch(storeCompaniesStatements(db, 'winter-2024', directoryRows(RAW), 1))
    for (const [slug, status] of STATUSES) {
      await db
        .prepare('INSERT INTO applications (yc_slug, company_name, status) VALUES (?1, ?1, ?2)')
        .bind(slug, status)
        .run()
    }
  })

  const sorts: (ExploreSort | null)[] = [null, 'name', 'team_size']
  const directions: SortDirection[] = ['asc', 'desc']
  const searches = [null, 'ai', '  ÉMILE ', 'payments', 'secretword', 'co-1', '\u0001x', '%']
  const industries = [null, 'ai', 'fin tech', 'b2b', 'zzz']

  // One test per industry (96 comparisons each) rather than all 480 in one: the comparisons are
  // CPU-bound local D1 work, about 2.5 s in total alone but over 8 s once the full suite runs its
  // files in parallel, which pushed a single test past vitest's 5 s default. 96 is a multiple of 3,
  // so the page rotation is the same as in one continuous run.
  it.each(industries)(
    'returns the same entries, order, pagination, batch_total and tracked (industry %s)',
    async (industry) => {
      const statuses = new Map(STATUSES)
      const startups = filterCompanies(RAW, criteria(industry))
      let compared = 0
      for (const sort of sorts) {
        for (const direction of directions) {
          for (const search of searches) {
            for (const hideContacted of [false, true]) {
              const page = pageRequest(1 + (compared % 3), [2, 5, 100][compared % 3])
              const query: ExploreQuery = { search, hideContacted, sort, direction, page }
              const actual = await exploreBatch(
                env.DB,
                'winter-2024',
                { min: 1, max: 10 },
                industryTokens(industry),
                query,
              )
              const label = JSON.stringify({ industry, query })
              const expected = referenceExplore(startups, statuses, query)
              const needle = search === null ? '' : rustTrim(search)
              if (needle.includes('\u0001')) {
                expect(actual.data, label).toEqual([])
                expect(actual.pagination.total, label).toBe(0)
                expect([actual.batch_total, actual.tracked], label).toEqual([
                  expected.batch_total,
                  expected.tracked,
                ])
              } else {
                expect(actual, label).toEqual(expected)
              }
              compared += 1
            }
          }
        }
      }
      expect(compared).toBe(96)
    },
  )

  it('keeps source order for case ties in both directions and orders by code point', async () => {
    const query = (direction: SortDirection): ExploreQuery => ({
      search: null,
      hideContacted: false,
      sort: 'name',
      direction,
      page: pageRequest(1, 100),
    })
    const ascending = await exploreBatch(
      env.DB,
      'winter-2024',
      { min: 1, max: 12 },
      [],
      query('asc'),
    )
    const descending = await exploreBatch(
      env.DB,
      'winter-2024',
      { min: 1, max: 12 },
      [],
      query('desc'),
    )
    const sameName = (result: ExploreResult) =>
      result.data
        .filter((entry) => entry.startup.name.toLowerCase() === 'alpha')
        .map((entry) => entry.startup.slug)
    expect(sameName(ascending)).toEqual(sameName(descending))
    expect(sameName(ascending).length).toBeGreaterThan(1)
    // U+1D504 sorts after U+FF57 by code point, although its UTF-16 surrogate sorts before it.
    const names = [...new Set(descending.data.map((entry) => entry.startup.name))]
    expect(names.slice(0, 3)).toEqual(['𝔄lpha', 'Ｗide', '日本 AI'])
  })

  it('treats industry tokens as substrings and never searches the description', async () => {
    const email = await exploreBatch(env.DB, 'winter-2024', { min: 1, max: 12 }, ['ai'], {
      search: null,
      hideContacted: false,
      sort: null,
      direction: 'asc',
      page: pageRequest(1, 100),
    })
    expect(email.data.some((entry) => entry.startup.industries.includes('Email'))).toBe(true)
    const secret = await exploreBatch(env.DB, 'winter-2024', { min: 1, max: 12 }, [], {
      search: 'secretword',
      hideContacted: false,
      sort: null,
      direction: 'asc',
      page: pageRequest(1, 100),
    })
    expect(secret.pagination.total).toBe(0)
    expect(secret.batch_total).toBeGreaterThan(0)
  })
})
