import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { batchSlug, parseBatches, recency } from '../../src/leads/batch-slug'
import { directoryRows, filterCompanies, parseCompanies } from '../../src/leads/directory-parse'
import { exploreBatch, storeCompaniesStatements } from '../../src/leads/directory-store'
import { industryTokens } from '../../src/leads/directory-parse'
import type { HuntCriteria } from '../../src/leads/types'
import { LegacyError } from '../../src/lib/errors'
import { pageRequest } from '../../src/lib/pagination'
import { resetDb } from '../support/db'
import batchJson from '../fixtures/leads/batch.json?raw'

function criteria(industry: string | null): HuntCriteria {
  return { batch: 'W24', team_size: { min: 1, max: 10 }, industry, limit: null, dry_run: true }
}

async function exploreFixture(industry: string | null) {
  const db = env.DB
  await db.batch(storeCompaniesStatements(db, 'winter-2024', directoryRows(batchJson), 1))
  return exploreBatch(db, 'winter-2024', { min: 1, max: 10 }, industryTokens(industry), {
    search: null,
    hideContacted: false,
    sort: null,
    direction: 'asc',
    page: pageRequest(null, null),
  })
}

describe('directory adapters (ported from leadsgen-infra/tests/adapters.rs)', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
  })

  it('batch_codes_map_to_yc_oss_slugs', () => {
    expect(batchSlug('W24')).toBe('winter-2024')
    expect(batchSlug('s24')).toBe('summer-2024')
    expect(batchSlug('F24')).toBe('fall-2024')
    expect(batchSlug('X25')).toBe('spring-2025')
    expect(batchSlug('SP25')).toBe('spring-2025')
    expect(batchSlug('Winter 2026')).toBe('winter-2026')
    expect(batchSlug('summer-2023')).toBe('summer-2023')
    expect(() => batchSlug('Q24')).toThrow(LegacyError)
    expect(() => batchSlug('W')).toThrow(LegacyError)
  })

  it('batches_are_sorted_newest_first', () => {
    const raw = `{"batches":{
      "winter-2024":{"name":"Winter 2024","count":248},
      "fall-2026":{"name":"Fall 2026","count":147},
      "summer-2024":{"name":"Summer 2024","count":248},
      "spring-2026":{"name":"Spring 2026","count":192},
      "unspecified":{"name":"Unspecified","count":1}
    }}`
    expect(parseBatches(raw).map((batch) => batch.slug)).toEqual([
      'fall-2026',
      'spring-2026',
      'summer-2024',
      'winter-2024',
    ])
  })

  it('companies_are_filtered_by_size_status_and_industry', async () => {
    const all = filterCompanies(batchJson, criteria(null))
    expect(all.map((startup) => startup.slug)).toEqual(['ledgerly', 'shipfast'])

    const saas = filterCompanies(batchJson, criteria('B2B SaaS'))
    expect(saas).toHaveLength(1)
    expect(saas[0].slug).toBe('shipfast')
    expect(saas[0].industries).toEqual(['B2B'])

    expect(filterCompanies(batchJson, criteria('fintech'))[0].slug).toBe('ledgerly')
  })

  it('the D1 sync plus the explore SQL give the same companies in the same order', async () => {
    for (const industry of [null, 'B2B SaaS', 'fintech', 'ai', 'developer tools', 'zzz']) {
      await resetDb(env.DB)
      const result = await exploreFixture(industry)
      expect(result.data.map((entry) => entry.startup)).toEqual(
        filterCompanies(batchJson, criteria(industry)),
      )
    }
  })
})

describe('batch slugs and the meta payload', () => {
  it('follows the Rust parsing quirks', () => {
    expect(batchSlug('w-24')).toBe('winter-2024')
    expect(batchSlug('winter-5')).toBe('winter-2005')
    expect(batchSlug('winter-100')).toBe('winter-100')
    expect(batchSlug('winter-+24')).toBe('winter-2024')
    expect(batchSlug('  W_24 ')).toBe('winter-2024')
    expect(batchSlug('sp2026')).toBe('spring-2026')
    expect(batchSlug('x25')).toBe('spring-2025')
    expect(() => batchSlug('winter-2024-x')).toThrow(
      'invalid input: unrecognized batch `winter-2024-x`; use codes like W24, S24, F24, X25 or names like winter-2024',
    )
    expect(() => batchSlug('w2024a')).toThrow(LegacyError)
    expect(() => batchSlug('w123')).toThrow(LegacyError)
    expect(() => batchSlug('')).toThrow(LegacyError)
  })

  it('ranks seasons and drops keys without a year', () => {
    expect(recency('fall-2025')).toEqual([2025, 4])
    expect(recency('foo-2020')).toEqual([2020, 0])
    expect(recency('other')).toEqual([0, 0])
    const raw = JSON.stringify({
      batches: {
        'foo-2020': { name: 'Foo' },
        'b-2020': { name: 'B', count: 3 },
        other: { name: 'Other', count: 9 },
        'winter-2020': { name: 'Winter 2020', count: 1, api: 'x' },
      },
    })
    expect(parseBatches(raw)).toEqual([
      { slug: 'winter-2020', name: 'Winter 2020', count: 1 },
      { slug: 'b-2020', name: 'B', count: 3 },
      { slug: 'foo-2020', name: 'Foo', count: 0 },
    ])
  })

  it('rejects a malformed meta payload with the Rust prefix', () => {
    expect(parseBatches('{}')).toEqual([])
    for (const raw of [
      'not json',
      '"text"',
      '{"batches":null}',
      '{"batches":{"winter-2024":{"count":1}}}',
      '{"batches":{"unspecified":{"name":"U","count":-1}}}',
      '{"batches":{"winter-2024":{"name":"W","count":1.5}}}',
    ]) {
      expect(() => parseBatches(raw), raw).toThrow(
        /^startup directory error: unexpected YC meta payload: /,
      )
    }
  })
})

describe('lenient company parsing (Rust serde rules)', () => {
  it('skips elements that serde would reject and keeps defaults for missing fields', () => {
    const raw = JSON.stringify([
      { slug: 'ok', name: 'Ok', team_size: 2 },
      { slug: 'null-batch', name: 'N', batch: null, team_size: 2 },
      { slug: 'null-tags', name: 'N', tags: null, team_size: 2 },
      { slug: 'float-size', name: 'N', team_size: 3.5 },
      { slug: 'string-size', name: 'N', team_size: 'many' },
      { slug: 'number-website', name: 'N', website: 5, team_size: 2 },
      { slug: 'mixed-industries', name: 'N', industries: ['a', 1], team_size: 2 },
      { slug: 7, name: 'N' },
      'not an object',
      {
        slug: 'null-strings',
        name: 'N',
        website: null,
        one_liner: null,
        status: null,
        team_size: 2,
      },
    ])
    expect(parseCompanies(raw).map((company) => company.slug)).toEqual(['ok', 'null-strings'])
    const [startup] = filterCompanies(raw, criteria(null))
    expect(startup).toEqual({
      slug: 'ok',
      name: 'Ok',
      website: null,
      batch: '',
      team_size: 2,
      industries: [],
      one_liner: '',
      tags: [],
      description: '',
    })
  })

  it('maps websites, industries and descriptions like Rust', () => {
    const raw = JSON.stringify([
      {
        slug: 'a',
        name: 'A',
        website: '  ',
        industry: 'Fintech',
        team_size: 1,
        status: 'ACTIVE',
        long_description: '  Long text.  ',
        one_liner: ' untrimmed ',
      },
      {
        slug: 'b',
        name: 'B',
        website: ' https://b.io ',
        team_size: 4294967295,
        status: 'Acquired',
      },
      { slug: 'c', name: 'C', team_size: 4294967296 },
    ])
    expect(
      filterCompanies(raw, { ...criteria(null), team_size: { min: 1, max: 4294967295 } }),
    ).toEqual([
      {
        slug: 'a',
        name: 'A',
        website: null,
        batch: '',
        team_size: 1,
        industries: ['Fintech'],
        one_liner: ' untrimmed ',
        tags: [],
        description: 'Long text.',
      },
    ])
  })

  it('reports a payload that is not an array with the Rust prefix', () => {
    expect(() => parseCompanies('{"a":1}')).toThrow(
      /^startup directory error: unexpected YC directory payload: /,
    )
    expect(() => parseCompanies('[')).toThrow(
      /^startup directory error: unexpected YC directory payload: /,
    )
  })

  it('matches industry tokens as plain substrings of the haystack', () => {
    const raw = JSON.stringify([
      { slug: 'mail', name: 'Mail', industry: 'Email', tags: ['Marketing'], team_size: 2 },
      { slug: 'fin', name: 'Fin', industries: ['Fin', 'Tech'], team_size: 2 },
    ])
    expect(filterCompanies(raw, criteria('ai')).map((startup) => startup.slug)).toEqual(['mail'])
    expect(filterCompanies(raw, criteria('fin tech')).map((startup) => startup.slug)).toEqual([
      'fin',
    ])
    expect(filterCompanies(raw, criteria('  ')).map((startup) => startup.slug)).toEqual([
      'mail',
      'fin',
    ])
  })
})
