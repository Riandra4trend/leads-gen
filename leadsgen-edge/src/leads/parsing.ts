import { legacy } from '../lib/errors'
import { asciiLower, rustTrim } from './text'
import {
  APPLICATION_STATUSES,
  type ApplicationSort,
  type ApplicationStatus,
  type ExploreSort,
  type SortDirection,
  type TeamSizeRange,
} from './types'

const U32_MAX = 4_294_967_295

export const DEFAULT_TEAM_SIZE: TeamSizeRange = { min: 1, max: 10 }

// Rust `u32::from_str`: an optional `+`, then ASCII digits only, at most u32::MAX.
export function parseU32(text: string): number | null {
  if (!/^\+?[0-9]+$/.test(text)) return null
  const value = Number(text.startsWith('+') ? text.slice(1) : text)
  return value <= U32_MAX ? value : null
}

export function parseTeamSizeRange(value: string): TeamSizeRange {
  const invalid = () => legacy.invalidInput(`team size must look like \`1-10\`, got \`${value}\``)
  const trimmed = rustTrim(value)
  const dash = trimmed.indexOf('-')
  const [minText, maxText] =
    dash === -1
      ? [trimmed, trimmed]
      : [rustTrim(trimmed.slice(0, dash)), rustTrim(trimmed.slice(dash + 1))]
  const min = parseU32(minText)
  const max = parseU32(maxText)
  if (min === null || max === null || min > max) throw invalid()
  return { min, max }
}

export function parseTeamSize(size: string | null | undefined): TeamSizeRange {
  const trimmed = size === null || size === undefined ? '' : rustTrim(size)
  return trimmed === '' ? { ...DEFAULT_TEAM_SIZE } : parseTeamSizeRange(trimmed)
}

export function parseApplicationStatus(value: string): ApplicationStatus {
  const wanted = asciiLower(rustTrim(value))
  const status = APPLICATION_STATUSES.find((candidate) => asciiLower(candidate) === wanted)
  if (status === undefined) throw legacy.invalidInput(`unknown application status \`${value}\``)
  return status
}

export function parseOrder(
  order: string | null | undefined,
  fallback: SortDirection,
): SortDirection {
  const normalized = order === null || order === undefined ? '' : rustTrim(order).toLowerCase()
  if (normalized === '') return fallback
  if (normalized === 'asc' || normalized === 'desc') return normalized
  throw legacy.invalidInput(`order must be \`asc\` or \`desc\`, got \`${normalized}\``)
}

export function parseExploreSort(sort: string | null | undefined): ExploreSort | null {
  const trimmed = sort === null || sort === undefined ? '' : rustTrim(sort)
  if (trimmed === '') return null
  if (trimmed === 'name' || trimmed === 'team_size') return trimmed
  throw legacy.invalidInput(`sort must be \`name\` or \`team_size\`, got \`${trimmed}\``)
}

export function parseApplicationSort(sort: string | null | undefined): ApplicationSort {
  const trimmed = sort === null || sort === undefined ? '' : rustTrim(sort)
  if (trimmed === '' || trimmed === 'applied_at') return 'applied_at'
  if (trimmed === 'company_name' || trimmed === 'status') return trimmed
  throw legacy.invalidInput(
    `sort must be \`applied_at\`, \`company_name\` or \`status\`, got \`${trimmed}\``,
  )
}
