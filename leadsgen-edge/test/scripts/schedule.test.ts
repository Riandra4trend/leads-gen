import { describe, expect, it } from 'vitest'
import { MINUTE_MS, scheduledMinute } from '../../scripts/lib/schedule.mts'

const MIDNIGHT = Date.UTC(2026, 9, 25)

describe('scheduledMinute (pnpm tick)', () => {
  it('rounds down to the current whole minute', () => {
    expect(scheduledMinute(MIDNIGHT, false)).toBe(MIDNIGHT)
    expect(scheduledMinute(MIDNIGHT + MINUTE_MS - 1, false)).toBe(MIDNIGHT)
    expect(scheduledMinute(MIDNIGHT + MINUTE_MS, false)).toBe(MIDNIGHT + MINUTE_MS)
  })

  it('with --cleanup, picks the latest past minute whose UTC minute % 15 is 7', () => {
    for (let minute = 0; minute < 24 * 60; minute++) {
      const now = MIDNIGHT + minute * MINUTE_MS + 12_345
      const chosen = scheduledMinute(now, true)
      expect(new Date(chosen).getUTCMinutes() % 15).toBe(7)
      expect(chosen % MINUTE_MS).toBe(0)
      expect(chosen).toBeLessThanOrEqual(now)
      expect(now - chosen).toBeLessThan(15 * MINUTE_MS)
    }
  })

  it('keeps a cleanup minute as it is and crosses midnight backwards', () => {
    const sevenPast = MIDNIGHT + 7 * MINUTE_MS
    expect(scheduledMinute(sevenPast + 30_000, true)).toBe(sevenPast)
    expect(scheduledMinute(MIDNIGHT + 1_000, true)).toBe(MIDNIGHT - 8 * MINUTE_MS)
  })
})
