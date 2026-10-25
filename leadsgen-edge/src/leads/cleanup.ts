import type { TickStep } from '../contracts/scheduler'
import { DIRECTORY_STALE_MAX_MS } from './directory-store'

export const CLEANUP_LEADS_RUNS_SQL = `DELETE FROM hunt_runs WHERE active_slot IS NULL AND id NOT IN
  (SELECT id FROM hunt_runs ORDER BY created_at DESC LIMIT 20)`

export const CLEANUP_LEADS_DIRECTORY_SQL = `DELETE FROM yc_companies WHERE batch_slug IN
  (SELECT substr(key, 7) FROM directory_syncs WHERE key GLOB 'batch:?*' AND synced_at < ?1)`

export const CLEANUP_LEADS_SYNCS_SQL = `DELETE FROM directory_syncs WHERE key GLOB 'batch:?*' AND synced_at < ?1`

// Keeps the newest 20 hunt runs (candidates and events go by cascade) and drops directory batches
// nobody used for 7 days; companies go first, while their sync rows still name them.
export const leadsCleanupStep: TickStep = {
  name: 'leads_cleanup',
  cleanupOnly: true,
  run: async (t) => {
    if (!t.budget.take('storage')) return
    const db = t.deps.db
    const cutoff = t.now - DIRECTORY_STALE_MAX_MS
    const results = await db.batch([
      db.prepare(CLEANUP_LEADS_RUNS_SQL),
      db.prepare(CLEANUP_LEADS_DIRECTORY_SQL).bind(cutoff),
      db.prepare(CLEANUP_LEADS_SYNCS_SQL).bind(cutoff),
    ])
    const changes = results.map((result) => result.meta.changes ?? 0)
    t.summary.steps.leads_cleanup = {
      hunt_runs: changes[0],
      yc_companies: changes[1],
      directory_syncs: changes[2],
    }
  },
}
