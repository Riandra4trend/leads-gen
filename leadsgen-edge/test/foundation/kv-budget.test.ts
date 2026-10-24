import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  KV_DELETE_CEILING,
  KV_INBOUND_CEILING,
  KV_UPLOAD_CEILING,
  reserveKvDelete,
  reserveKvWrite,
} from '../../src/lib/kv-budget'
import { resetDb } from '../support/db'

const DAY = '2026-10-25'

async function counter(name: string, day = DAY): Promise<number | null> {
  const row = await env.DB.prepare('SELECT value FROM daily_counters WHERE day = ?1 AND name = ?2')
    .bind(day, name)
    .first<{ value: number }>()
  return row?.value ?? null
}

describe('KV write budget', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
  })

  it('exposes the documented ceilings', () => {
    expect(KV_UPLOAD_CEILING).toBe(900)
    expect(KV_INBOUND_CEILING).toBe(600)
    expect(KV_DELETE_CEILING).toBe(900)
  })

  it('grants exactly the ceiling and refuses the rest', async () => {
    const results = []
    for (let i = 0; i < 5; i++) results.push(await reserveKvWrite(env.DB, DAY, 3))
    expect(results).toEqual([true, true, true, false, false])
    expect(await counter('kv_writes')).toBe(3)
  })

  it('keeps uploads possible after inbound mail reaches its lower ceiling', async () => {
    await env.DB.prepare(
      "INSERT INTO daily_counters (day, name, value) VALUES (?1, 'kv_writes', ?2)",
    )
      .bind(DAY, KV_INBOUND_CEILING)
      .run()
    expect(await reserveKvWrite(env.DB, DAY, KV_INBOUND_CEILING)).toBe(false)
    expect(await reserveKvWrite(env.DB, DAY, KV_UPLOAD_CEILING)).toBe(true)
    expect(await counter('kv_writes')).toBe(KV_INBOUND_CEILING + 1)
  })

  it('counts each UTC day and deletes separately', async () => {
    expect(await reserveKvWrite(env.DB, DAY, 1)).toBe(true)
    expect(await reserveKvWrite(env.DB, DAY, 1)).toBe(false)
    expect(await reserveKvWrite(env.DB, '2026-10-26', 1)).toBe(true)
    expect(await reserveKvDelete(env.DB, DAY)).toBe(true)
    expect(await counter('kv_deletes')).toBe(1)
    expect(await counter('kv_writes', '2026-10-26')).toBe(1)
  })

  it('never exceeds the ceiling under concurrent reservations', async () => {
    const results = await Promise.all(
      Array.from({ length: 12 }, () => reserveKvWrite(env.DB, DAY, 5)),
    )
    expect(results.filter(Boolean)).toHaveLength(5)
    expect(await counter('kv_writes')).toBe(5)
  })
})
