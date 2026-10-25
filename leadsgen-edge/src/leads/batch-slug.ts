import { errorMessage, legacy, type LegacyError } from '../lib/errors'
import { parseU32 } from './parsing'
import { compareCodePoints, rustTrim } from './text'
import type { BatchInfo } from './types'

const SEASONS: Readonly<Record<string, string>> = {
  w: 'winter',
  winter: 'winter',
  s: 'summer',
  summer: 'summer',
  f: 'fall',
  fall: 'fall',
  x: 'spring',
  sp: 'spring',
  spring: 'spring',
}

const SEASON_RANK: Readonly<Record<string, number>> = { winter: 1, spring: 2, summer: 3, fall: 4 }

function seasonOf(prefix: string): string | null {
  return Object.hasOwn(SEASONS, prefix) ? SEASONS[prefix] : null
}

export function batchSlug(batch: string): string {
  const invalid = () =>
    legacy.invalidInput(
      `unrecognized batch \`${batch}\`; use codes like W24, S24, F24, X25 or names like winter-2024`,
    )
  const normalized = rustTrim(batch).toLowerCase().replace(/[ _]/g, '-')

  const dash = normalized.indexOf('-')
  if (dash !== -1) {
    const season = seasonOf(normalized.slice(0, dash))
    const year = parseU32(normalized.slice(dash + 1))
    if (season === null || year === null) throw invalid()
    return `${season}-${year < 100 ? 2000 + year : year}`
  }

  const digitsStart = normalized.search(/[0-9]/)
  if (digitsStart === -1) throw invalid()
  const season = seasonOf(normalized.slice(0, digitsStart))
  const digits = normalized.slice(digitsStart)
  const year = parseU32(digits)
  if (season === null || year === null) throw invalid()
  if (digits.length === 2) return `${season}-${2000 + year}`
  if (digits.length === 4) return `${season}-${year}`
  throw invalid()
}

export function recency(slug: string): [year: number, rank: number] {
  const dash = slug.indexOf('-')
  if (dash === -1) return [0, 0]
  const season = slug.slice(0, dash)
  const year = parseU32(slug.slice(dash + 1)) ?? 0
  return [year, Object.hasOwn(SEASON_RANK, season) ? SEASON_RANK[season] : 0]
}

function metaError(detail: string): LegacyError {
  return legacy.directory(`unexpected YC meta payload: ${detail}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function describe(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'sequence'
  return typeof value === 'object' ? 'map' : typeof value
}

function batchEntry(slug: string, value: unknown): BatchInfo {
  if (!isRecord(value))
    throw metaError(`invalid type: ${describe(value)}, expected struct YcOssBatch`)
  if (typeof value.name !== 'string') {
    throw metaError(
      value.name === undefined
        ? 'missing field `name`'
        : `invalid type: ${describe(value.name)}, expected a string`,
    )
  }
  const count = value.count === undefined ? 0 : value.count
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw metaError(`invalid type: ${describe(count)} \`${String(count)}\`, expected usize`)
  }
  return { slug, name: value.name, count }
}

// Mirrors Rust parse_batches: BTreeMap key order, years > 0 only, then a stable newest-first sort.
export function parseBatches(raw: string): BatchInfo[] {
  let meta: unknown
  try {
    meta = JSON.parse(raw)
  } catch (error) {
    throw metaError(errorMessage(error))
  }
  if (!isRecord(meta)) throw metaError(`invalid type: ${describe(meta)}, expected struct YcOssMeta`)
  if (meta.batches === undefined) return []
  if (!isRecord(meta.batches)) {
    throw metaError(`invalid type: ${describe(meta.batches)}, expected a map`)
  }
  const batches = meta.batches
  return Object.keys(batches)
    .sort(compareCodePoints)
    .map((slug) => batchEntry(slug, batches[slug]))
    .filter((batch) => recency(batch.slug)[0] > 0)
    .sort((left, right) => {
      const [leftYear, leftRank] = recency(left.slug)
      const [rightYear, rightRank] = recency(right.slug)
      return rightYear - leftYear || rightRank - leftRank
    })
}
