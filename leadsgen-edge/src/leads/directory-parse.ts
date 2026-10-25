import { errorMessage, legacy } from '../lib/errors'
import { asciiLower, rustTrim, splitWhitespace } from './text'
import type { HuntCriteria, Startup } from './types'

const U32_MAX = 4_294_967_295
const I64_LIMIT = 2 ** 63
export const SEARCH_SEPARATOR = '\u001f'

// One yc-oss element after Rust's lenient serde rules (YcOssCompany); malformed elements are skipped.
export type YcCompany = {
  slug: string
  name: string
  website: string | null
  batch: string
  teamSize: number | null
  industry: string | null
  subindustry: string | null
  industries: string[]
  tags: string[]
  status: string | null
  oneLiner: string | null
  longDescription: string | null
}

export type DirectoryRow = {
  startup: Startup
  teamSize: number
  nameLower: string
  industryHaystack: string
  searchText: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const MALFORMED = Symbol('malformed')
type Lenient<T> = T | typeof MALFORMED

// Option<String> with #[serde(default)]: absent or null is None, any other non-string is an error.
function optionalString(value: unknown): Lenient<string | null> {
  if (value === undefined || value === null) return null
  return typeof value === 'string' ? value : MALFORMED
}

// String / Vec<String> with #[serde(default)]: absent takes the default, but null is an error.
function defaultedString(value: unknown): Lenient<string> {
  if (value === undefined) return ''
  return typeof value === 'string' ? value : MALFORMED
}

function defaultedStrings(value: unknown): Lenient<string[]> {
  if (value === undefined) return []
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return MALFORMED
  return value
}

function optionalI64(value: unknown): Lenient<number | null> {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isInteger(value)) return MALFORMED
  return value >= -I64_LIMIT && value < I64_LIMIT ? value : MALFORMED
}

function companyFrom(entry: unknown): YcCompany | null {
  if (!isRecord(entry) || typeof entry.slug !== 'string' || typeof entry.name !== 'string') {
    return null
  }
  const fields = {
    website: optionalString(entry.website),
    batch: defaultedString(entry.batch),
    teamSize: optionalI64(entry.team_size),
    industry: optionalString(entry.industry),
    subindustry: optionalString(entry.subindustry),
    industries: defaultedStrings(entry.industries),
    tags: defaultedStrings(entry.tags),
    status: optionalString(entry.status),
    oneLiner: optionalString(entry.one_liner),
    longDescription: optionalString(entry.long_description),
  }
  if (Object.values(fields).some((value) => value === MALFORMED)) return null
  return { slug: entry.slug, name: entry.name, ...(fields as Omit<YcCompany, 'slug' | 'name'>) }
}

export function parseCompanies(raw: string): YcCompany[] {
  let entries: unknown
  try {
    entries = JSON.parse(raw)
  } catch (error) {
    throw legacy.directory(`unexpected YC directory payload: ${errorMessage(error)}`)
  }
  if (!Array.isArray(entries)) {
    throw legacy.directory('unexpected YC directory payload: invalid type, expected a sequence')
  }
  return entries.map(companyFrom).filter((company): company is YcCompany => company !== null)
}

export function knownTeamSize(company: YcCompany): number | null {
  const size = company.teamSize
  return size !== null && size > 0 && size <= U32_MAX ? size : null
}

export function isActive(company: YcCompany): boolean {
  return company.status === null || asciiLower(company.status) === 'active'
}

export function industryHaystack(company: YcCompany): string {
  return [company.industry, company.subindustry, ...company.industries, ...company.tags]
    .filter((value): value is string => value !== null)
    .map((value) => value.toLowerCase())
    .join(' | ')
}

export function industryTokens(industry: string | null): string[] {
  if (industry === null || rustTrim(industry) === '') return []
  return splitWhitespace(industry).map((token) => token.toLowerCase())
}

export function matchesIndustry(haystack: string, tokens: readonly string[]): boolean {
  return tokens.every((token) => haystack.includes(token))
}

export function toStartup(company: YcCompany): Startup {
  const industries =
    company.industries.length === 0 && company.industry !== null
      ? [company.industry]
      : company.industries
  return {
    slug: company.slug,
    name: company.name,
    website: company.website !== null && rustTrim(company.website) !== '' ? company.website : null,
    batch: company.batch,
    team_size: knownTeamSize(company),
    industries,
    one_liner: company.oneLiner ?? '',
    tags: company.tags,
    description: rustTrim(company.longDescription ?? ''),
  }
}

// Explore's `q` matches name, one-liner, slug, industries and tags (never description or website).
export function searchText(startup: Startup): string {
  return [startup.name, startup.one_liner, startup.slug, ...startup.industries, ...startup.tags]
    .map((field) => field.toLowerCase())
    .join(SEARCH_SEPARATOR)
}

// Every active company with a known team size, in source order; size and industry are filtered
// per request in SQL.
export function directoryRows(raw: string): DirectoryRow[] {
  const rows: DirectoryRow[] = []
  for (const company of parseCompanies(raw)) {
    const teamSize = knownTeamSize(company)
    if (!isActive(company) || teamSize === null) continue
    const startup = toStartup(company)
    rows.push({
      startup,
      teamSize,
      nameLower: startup.name.toLowerCase(),
      industryHaystack: industryHaystack(company),
      searchText: searchText(startup),
    })
  }
  return rows
}

// The Rust `filter_companies`: active, known size within range, every industry token present.
export function filterCompanies(raw: string, criteria: HuntCriteria): Startup[] {
  const tokens = industryTokens(criteria.industry)
  return parseCompanies(raw)
    .filter(isActive)
    .filter((company) => {
      const size = knownTeamSize(company)
      return size !== null && size >= criteria.team_size.min && size <= criteria.team_size.max
    })
    .filter((company) => matchesIndustry(industryHaystack(company), tokens))
    .map(toStartup)
}
