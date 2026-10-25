export const MINUTE_MS = 60_000
const CLEANUP_EVERY_MINUTES = 15
const CLEANUP_MINUTE = 7

// The latest whole minute at or before `now`. With cleanup, the latest minute the Worker treats as a
// cleanup tick: UTC minute % 15 == 7, the rule of isCleanupMinute in src/scheduler/tick.ts.
export function scheduledMinute(now: number, cleanup: boolean): number {
  const minute = Math.floor(now / MINUTE_MS) * MINUTE_MS
  if (!cleanup) return minute
  const sinceCleanup =
    (new Date(minute).getUTCMinutes() - CLEANUP_MINUTE + CLEANUP_EVERY_MINUTES) %
    CLEANUP_EVERY_MINUTES
  return minute - sinceCleanup * MINUTE_MS
}
