export const TICK_LEASE_MS = 55_000

export const TICK_LEASE_ACQUIRE_SQL = `INSERT INTO scheduler_leases (name, holder, acquired_at, expires_at) VALUES ('tick', ?1, ?2, ?3)
ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, acquired_at = excluded.acquired_at,
  expires_at = excluded.expires_at
WHERE scheduler_leases.expires_at < excluded.acquired_at
RETURNING holder`

export const TICK_LEASE_RELEASE_SQL = `UPDATE scheduler_leases SET expires_at = 0 WHERE name = 'tick' AND holder = ?1`

export async function acquireTickLease(
  db: D1Database,
  holder: string,
  now: number,
  ttlMs: number = TICK_LEASE_MS,
): Promise<boolean> {
  const row = await db
    .prepare(TICK_LEASE_ACQUIRE_SQL)
    .bind(holder, now, now + ttlMs)
    .first<{ holder: string }>()
  return row?.holder === holder
}

export function releaseTickLease(db: D1Database, holder: string): D1PreparedStatement {
  return db.prepare(TICK_LEASE_RELEASE_SQL).bind(holder)
}
