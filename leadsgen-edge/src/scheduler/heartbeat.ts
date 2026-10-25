import type { TickSummary } from '../contracts/scheduler'
import { isoFromMs, MINUTE_MS } from '../lib/time'

export const SCHEDULER_STALE_AFTER_MS = 3 * MINUTE_MS
export const TICK_SUMMARY_MAX_CHARS = 8192

export const HEARTBEAT_START_SQL = `UPDATE scheduler_state SET last_tick_started_at = ?1, updated_at = ?1 WHERE id = 1`

export const HEARTBEAT_FINISH_SQL = `UPDATE scheduler_state
SET last_tick_finished_at = ?1, last_tick_summary_json = ?2,
    consecutive_tick_errors = CASE WHEN ?3 > 0 THEN consecutive_tick_errors + 1 ELSE 0 END, updated_at = ?1
WHERE id = 1`

const SYSTEM_STATE_SQL = `SELECT last_tick_started_at, last_tick_finished_at, last_tick_summary_json,
  provider_health, provider_detail, mail_paused_until
FROM scheduler_state WHERE id = 1`

export type ProviderHealth = 'ok' | 'config_error' | 'quota_exhausted'

export type SystemSummary = {
  scheduler_healthy: boolean
  last_tick_at: string | null
  provider_health: ProviderHealth
  provider_detail: string | null
  last_tick_summary: TickSummary | null
}

type StateRow = {
  last_tick_started_at: number | null
  last_tick_finished_at: number | null
  last_tick_summary_json: string | null
  provider_health: ProviderHealth
  provider_detail: string | null
  mail_paused_until: number | null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// The stored JSON is ours, but it is shown to the SPA as is, so only the documented shape passes:
// numeric counters per step and string errors. Anything else reads as no summary.
export function parseTickSummary(json: string | null): TickSummary | null {
  if (json === null) return null
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (!isRecord(value) || !isRecord(value.steps) || !Array.isArray(value.errors)) return null
  const steps: TickSummary['steps'] = {}
  for (const [step, counters] of Object.entries(value.steps)) {
    if (!isRecord(counters)) return null
    const numeric = Object.entries(counters).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number',
    )
    steps[step] = Object.fromEntries(numeric)
  }
  const errors: TickSummary['errors'] = []
  for (const error of value.errors) {
    if (!isRecord(error) || typeof error.step !== 'string' || typeof error.message !== 'string') {
      return null
    }
    errors.push({ step: error.step, message: error.message })
  }
  return { steps, errors }
}

export function heartbeatStart(db: D1Database, now: number): Promise<D1Result> {
  return db.prepare(HEARTBEAT_START_SQL).bind(now).run()
}

export function summaryJson(summary: TickSummary): string {
  const json = JSON.stringify(summary)
  if (json.length <= TICK_SUMMARY_MAX_CHARS) return json
  const compact = JSON.stringify({
    steps: summary.steps,
    errors: summary.errors.slice(0, 5).map((error) => ({
      step: error.step,
      message: error.message.slice(0, 200),
    })),
  })
  return compact.length <= TICK_SUMMARY_MAX_CHARS
    ? compact
    : JSON.stringify({ steps: {}, errors: [{ step: 'tick', message: 'summary too large' }] })
}

export function heartbeatFinish(
  db: D1Database,
  now: number,
  summary: TickSummary,
): D1PreparedStatement {
  return db.prepare(HEARTBEAT_FINISH_SQL).bind(now, summaryJson(summary), summary.errors.length)
}

export async function readSystemSummary(db: D1Database, now: number): Promise<SystemSummary> {
  const row = await db.prepare(SYSTEM_STATE_SQL).first<StateRow>()
  const finishedAt = row?.last_tick_finished_at ?? null
  return {
    scheduler_healthy: finishedAt !== null && now - finishedAt <= SCHEDULER_STALE_AFTER_MS,
    last_tick_at: isoFromMs(finishedAt),
    provider_health: row?.provider_health ?? 'ok',
    provider_detail: row?.provider_detail ?? null,
    last_tick_summary: parseTickSummary(row?.last_tick_summary_json ?? null),
  }
}
