import { describe, expect, it } from 'vitest'
import {
  firstOfNextUtcMonth,
  isoFromMs,
  msFromIsoWithOffset,
  nextUtcMidnight,
  sqliteUtcText,
  utcDay,
} from '../../src/lib/time'

describe('time helpers', () => {
  it('computes the UTC day at both edges of midnight', () => {
    expect(utcDay(Date.parse('2026-10-25T23:59:59.999Z'))).toBe('2026-10-25')
    expect(utcDay(Date.parse('2026-10-26T00:00:00.000Z'))).toBe('2026-10-26')
  })

  it('finds the next UTC midnight and the first of the next month', () => {
    expect(isoFromMs(nextUtcMidnight(Date.parse('2026-10-25T09:14:02.120Z')))).toBe(
      '2026-10-26T00:00:00.000Z',
    )
    expect(isoFromMs(nextUtcMidnight(Date.parse('2026-12-31T23:59:59.999Z')))).toBe(
      '2027-01-01T00:00:00.000Z',
    )
    expect(isoFromMs(firstOfNextUtcMonth(Date.parse('2026-12-15T10:00:00Z')))).toBe(
      '2027-01-01T00:00:00.000Z',
    )
  })

  it('formats ISO strings with milliseconds and keeps null', () => {
    expect(isoFromMs(Date.UTC(2026, 9, 25, 9, 14, 2, 120))).toBe('2026-10-25T09:14:02.120Z')
    expect(isoFromMs(null)).toBeNull()
  })

  it('accepts ISO timestamps with Z or an explicit offset', () => {
    expect(msFromIsoWithOffset('2026-10-25T09:00:00Z')).toBe(Date.UTC(2026, 9, 25, 9))
    expect(msFromIsoWithOffset('2026-10-25T16:00:00+07:00')).toBe(Date.UTC(2026, 9, 25, 9))
    expect(msFromIsoWithOffset('2026-10-25T09:00:00.250-00:00')).toBe(
      Date.UTC(2026, 9, 25, 9, 0, 0, 250),
    )
  })

  it('rejects ISO timestamps without an offset', () => {
    expect(() => msFromIsoWithOffset('2026-10-25T09:00:00')).toThrow(RangeError)
    expect(() => msFromIsoWithOffset('2026-10-25')).toThrow(RangeError)
    expect(() => msFromIsoWithOffset('tomorrow')).toThrow(RangeError)
  })

  it('renders SQLite CURRENT_TIMESTAMP text in UTC', () => {
    expect(sqliteUtcText(Date.UTC(2026, 9, 23, 9, 14, 2, 999))).toBe('2026-10-23 09:14:02')
  })
})
