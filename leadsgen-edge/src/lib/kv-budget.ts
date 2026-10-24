export const KV_UPLOAD_CEILING = 900
export const KV_INBOUND_CEILING = 600
export const KV_DELETE_CEILING = 900

export type KvCounter = 'kv_writes' | 'kv_deletes'

export const KV_RESERVE_SQL = `INSERT INTO daily_counters (day, name, value) VALUES (?1, ?2, 1)
ON CONFLICT (day, name) DO UPDATE SET value = value + 1 WHERE daily_counters.value < ?3
RETURNING value`

export function kvReserveStatement(
  db: D1Database,
  day: string,
  counter: KvCounter,
  ceiling: number,
): D1PreparedStatement {
  return db.prepare(KV_RESERVE_SQL).bind(day, counter, ceiling)
}

async function reserve(db: D1Database, day: string, counter: KvCounter, ceiling: number) {
  const row = await kvReserveStatement(db, day, counter, ceiling).first<{ value: number }>()
  return row !== null
}

export function reserveKvWrite(db: D1Database, day: string, ceiling: number): Promise<boolean> {
  return reserve(db, day, 'kv_writes', ceiling)
}

export function reserveKvDelete(db: D1Database, day: string): Promise<boolean> {
  return reserve(db, day, 'kv_deletes', KV_DELETE_CEILING)
}
