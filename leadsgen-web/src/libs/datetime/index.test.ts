import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  daysUntilWeekday,
  formatBytes,
  formatDayHeading,
  formatRelative,
  formatTime,
  isDateTimeLocalValue,
  localTimeZone,
  localValueAtHour,
  localValueIn,
  minScheduleLocal,
  toDateTimeLocalValue,
  toUtcIso,
  utcOffsetLabel,
} from './index'

function inZone(zone: string) {
  beforeEach(() => {
    vi.stubEnv('TZ', zone)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })
}

describe('in Asia/Jakarta', () => {
  inZone('Asia/Jakarta')

  it('reports the zone and its offset', () => {
    expect(localTimeZone()).toBe('Asia/Jakarta')
    expect(utcOffsetLabel(Date.parse('2026-01-15T12:00:00Z'))).toBe('UTC+07:00')
    expect(utcOffsetLabel(Date.parse('2026-07-15T12:00:00Z'))).toBe('UTC+07:00')
  })

  it('stores a local wall time as UTC', () => {
    expect(toUtcIso('2026-10-25T08:00')).toBe('2026-10-25T01:00:00.000Z')
    expect(toUtcIso('2026-10-26T06:30')).toBe('2026-10-25T23:30:00.000Z')
  })

  it('shows a stored UTC time as local wall time', () => {
    expect(toDateTimeLocalValue('2026-10-25T23:30:00.000Z')).toBe('2026-10-26T06:30')
    expect(formatTime('2026-10-25T01:00:00.000Z')).toBe(
      new Intl.DateTimeFormat(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date('2026-10-25T01:00:00.000Z')),
    )
    expect(formatTime('2026-10-25T01:00:00.000Z', 'UTC')).toContain('01')
  })

  it('round-trips local values', () => {
    for (const value of ['2026-01-01T00:00', '2026-10-25T08:00', '2026-12-31T23:59']) {
      expect(toDateTimeLocalValue(toUtcIso(value))).toBe(value)
    }
  })

  it('computes the earliest schedulable minute and the quick picks', () => {
    const now = Date.parse('2026-10-25T01:00:30.000Z')
    expect(minScheduleLocal(now)).toBe('2026-10-25T08:01')
    expect(localValueIn(60, now)).toBe('2026-10-25T09:00')
    expect(localValueAtHour(1, 8, now)).toBe('2026-10-26T08:00')
    expect(daysUntilWeekday(1, now)).toBe(1)
    expect(daysUntilWeekday(0, now)).toBe(7)
  })

  it('names today and yesterday by local day', () => {
    const now = Date.parse('2026-10-25T01:00:00.000Z')
    expect(formatDayHeading('2026-10-24T17:30:00.000Z', now)).toBe('Today')
    expect(formatDayHeading('2026-10-24T16:30:00.000Z', now)).toBe('Yesterday')
    expect(formatDayHeading('2026-10-20T05:00:00.000Z', now)).toBe(
      new Intl.DateTimeFormat(undefined, {
        weekday: 'long',
        month: 'short',
        day: 'numeric',
      }).format(new Date('2026-10-20T05:00:00.000Z')),
    )
  })
})

describe('in America/New_York across daylight saving time', () => {
  inZone('America/New_York')

  it('reports the zone and both offsets', () => {
    expect(localTimeZone()).toBe('America/New_York')
    expect(utcOffsetLabel(Date.parse('2026-01-15T12:00:00Z'))).toBe('UTC-05:00')
    expect(utcOffsetLabel(Date.parse('2026-07-15T12:00:00Z'))).toBe('UTC-04:00')
  })

  it('uses standard time before and daylight time after the March change', () => {
    expect(toUtcIso('2026-03-08T01:30')).toBe('2026-03-08T06:30:00.000Z')
    expect(toUtcIso('2026-03-08T03:30')).toBe('2026-03-08T07:30:00.000Z')
  })

  it('moves a skipped wall time forward to the first valid minute', () => {
    expect(toDateTimeLocalValue(toUtcIso('2026-03-08T02:30'))).toBe('2026-03-08T03:30')
  })

  it('uses daylight time before and standard time after the November change', () => {
    expect(toUtcIso('2026-11-01T00:30')).toBe('2026-11-01T04:30:00.000Z')
    expect(toUtcIso('2026-11-01T03:00')).toBe('2026-11-01T08:00:00.000Z')
  })

  it('round-trips local values on both sides of each change', () => {
    for (const value of [
      '2026-03-07T23:30',
      '2026-03-08T01:59',
      '2026-03-08T03:00',
      '2026-10-31T23:00',
      '2026-11-01T00:59',
      '2026-11-01T02:00',
      '2026-11-02T08:00',
    ]) {
      expect(toDateTimeLocalValue(toUtcIso(value))).toBe(value)
    }
  })

  it('round-trips stored UTC instants that land on a change day', () => {
    for (const iso of [
      '2026-03-08T06:59:00.000Z',
      '2026-03-08T07:00:00.000Z',
      '2026-11-01T05:59:00.000Z',
      '2026-11-01T07:00:00.000Z',
    ]) {
      expect(toUtcIso(toDateTimeLocalValue(iso))).toBe(iso)
    }
  })

  it('counts a 23-hour day as one day for headings', () => {
    const now = Date.parse('2026-03-09T12:00:00.000Z')
    expect(formatDayHeading('2026-03-08T12:00:00.000Z', now)).toBe('Yesterday')
    expect(formatDayHeading('2026-03-09T04:30:00.000Z', now)).toBe('Today')
  })
})

describe('validation of datetime-local values', () => {
  it('accepts minute and second precision', () => {
    expect(isDateTimeLocalValue('2026-10-25T08:00')).toBe(true)
    expect(isDateTimeLocalValue('2026-10-25T08:00:30')).toBe(true)
  })

  it('rejects values with an offset or the wrong shape', () => {
    expect(isDateTimeLocalValue('')).toBe(false)
    expect(isDateTimeLocalValue('2026-10-25')).toBe(false)
    expect(isDateTimeLocalValue('2026-10-25T08:00Z')).toBe(false)
    expect(isDateTimeLocalValue('2026-10-25T08:00+07:00')).toBe(false)
    expect(isDateTimeLocalValue('2026-13-45T99:99')).toBe(false)
    expect(() => toUtcIso('tomorrow')).toThrow(RangeError)
  })
})

describe('formatRelative', () => {
  const now = Date.parse('2026-10-25T09:00:00.000Z')
  const relative = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

  it('says now for less than a minute', () => {
    expect(formatRelative('2026-10-25T08:59:30.000Z', now)).toBe(relative.format(0, 'second'))
  })

  it('picks the largest fitting unit in both directions', () => {
    expect(formatRelative('2026-10-25T08:55:00.000Z', now)).toBe(relative.format(-5, 'minute'))
    expect(formatRelative('2026-10-25T12:00:00.000Z', now)).toBe(relative.format(3, 'hour'))
    expect(formatRelative('2026-10-23T09:00:00.000Z', now)).toBe(relative.format(-2, 'day'))
    expect(formatRelative('2026-11-08T09:00:00.000Z', now)).toBe(relative.format(2, 'week'))
    expect(formatRelative('2025-10-25T09:00:00.000Z', now)).toBe(relative.format(-1, 'year'))
  })
})

describe('formatBytes', () => {
  it('uses B, KB, MB and GB', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(1023)).toBe('1023 B')
    expect(formatBytes(186_368)).toBe('182 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB')
  })
})
