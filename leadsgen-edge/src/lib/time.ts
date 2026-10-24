export const SECOND_MS = 1000
export const MINUTE_MS = 60 * SECOND_MS
export const HOUR_MS = 60 * MINUTE_MS
export const DAY_MS = 24 * HOUR_MS

const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/i

export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function nextUtcMidnight(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1)
}

export function firstOfNextUtcMonth(ms: number): number {
  const date = new Date(ms)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

export function isoFromMs(ms: number): string
export function isoFromMs(ms: number | null): string | null
export function isoFromMs(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString()
}

export function msFromIsoWithOffset(value: string): number {
  if (!ISO_WITH_OFFSET.test(value)) {
    throw new RangeError('timestamp must be ISO 8601 with Z or an explicit UTC offset')
  }
  const ms = Date.parse(value)
  if (Number.isNaN(ms)) {
    throw new RangeError('timestamp is not a valid date')
  }
  return ms
}

export function sqliteUtcText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
}
