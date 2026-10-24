import type { TickStep } from '../contracts/scheduler'
import { DAY_MS, utcDay } from '../lib/time'

export const CLEANUP_CORE_SQL = `DELETE FROM sessions WHERE id IN
  (SELECT id FROM sessions WHERE expires_at < ?1 OR absolute_expires_at < ?1 LIMIT 200)`

export const CLEANUP_CORE_FAILURES_SQL = `DELETE FROM auth_failures WHERE id IN (SELECT id FROM auth_failures WHERE created_at < ?1 LIMIT 1000)`

export const CLEANUP_CORE_AUDIT_SQL = `DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE at < ?1 LIMIT 500)`

export const CLEANUP_CORE_COUNTERS_SQL = `DELETE FROM daily_counters WHERE day < ?1`

export const AUTH_FAILURE_RETENTION_MS = DAY_MS
export const AUDIT_RETENTION_MS = 365 * DAY_MS
export const COUNTER_RETENTION_MS = 14 * DAY_MS

export const coreCleanupStep: TickStep = {
  name: 'core_cleanup',
  cleanupOnly: true,
  run: async (t) => {
    if (!t.budget.take('storage')) return
    const db = t.deps.db
    const results = await db.batch([
      db.prepare(CLEANUP_CORE_SQL).bind(t.now),
      db.prepare(CLEANUP_CORE_FAILURES_SQL).bind(t.now - AUTH_FAILURE_RETENTION_MS),
      db.prepare(CLEANUP_CORE_AUDIT_SQL).bind(t.now - AUDIT_RETENTION_MS),
      db.prepare(CLEANUP_CORE_COUNTERS_SQL).bind(utcDay(t.now - COUNTER_RETENTION_MS)),
    ])
    const changes = results.map((result) => result.meta.changes ?? 0)
    t.summary.steps.core_cleanup = {
      sessions: changes[0],
      auth_failures: changes[1],
      audit_log: changes[2],
      daily_counters: changes[3],
    }
  },
}
