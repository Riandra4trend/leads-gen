import { clearSessionCache } from '../../src/auth/sessions'

// Children before parents, so foreign keys never block a delete. d1_migrations is never touched.
const DELETE_ORDER = [
  'message_attachments',
  'campaign_attachments',
  'inbound_attachments',
  'campaign_recipients',
  'messages',
  'webhook_events',
  'suppressions',
  'inbound_messages',
  'campaigns',
  'templates',
  'identities',
  'hunt_events',
  'hunt_candidates',
  'hunt_runs',
  'yc_companies',
  'directory_syncs',
  'yc_batches',
  'applications',
  'outreach_profile',
  'app_config',
  'scheduler_state',
  'scheduler_leases',
  'daily_counters',
  'attachments',
  'audit_log',
  'auth_failures',
  'sessions',
  'users',
] as const

const SINGLETON_DEFAULTS = [
  'INSERT INTO app_config (id) VALUES (1)',
  'INSERT INTO outreach_profile (id) VALUES (1)',
  'INSERT INTO scheduler_state (id) VALUES (1)',
]

export async function resetDb(db: D1Database): Promise<void> {
  clearSessionCache()
  await db.batch([
    ...DELETE_ORDER.map((table) => db.prepare(`DELETE FROM ${table}`)),
    ...SINGLETON_DEFAULTS.map((sql) => db.prepare(sql)),
  ])
}

export async function countRows(db: D1Database, table: string): Promise<number> {
  const row = await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>()
  return row?.n ?? 0
}
