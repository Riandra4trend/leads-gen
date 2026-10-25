import { z } from 'zod'
import type { TMailConfig, TQuota } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import type { MessageKind, QuotaUsage } from '../contracts/mail'
import type { BaseDeps } from '../deps'
import { guardedAuditStatement } from '../lib/audit'
import { apiError } from '../lib/errors'
import { methodGuard, ok, readJson } from '../lib/http'
import { KV_INBOUND_CEILING, KV_UPLOAD_CEILING } from '../lib/kv-budget'
import { isoFromMs, nextUtcMidnight, utcDay } from '../lib/time'
import type { ProviderHealth } from '../scheduler/heartbeat'
import { actorOf, requireUser } from '../security/gate'
import { displayName } from './api-helpers'
import { MESSAGE_KINDS } from './kinds'

export const QUOTA_USAGE_SQL = `SELECT kind, COALESCE(SUM(quota_cost), 0) AS used FROM messages WHERE cap_day = ?1 GROUP BY kind`

export const QUOTA_CAP_SQL = `SELECT COALESCE(daily_send_cap, ?1) AS daily_cap, daily_send_cap, version FROM app_config WHERE id = 1`

const PROVIDER_STATE_SQL = `SELECT mail_paused_until, provider_health, provider_detail FROM scheduler_state WHERE id = 1`

const KV_WRITES_SQL = `SELECT value FROM daily_counters WHERE day = ?1 AND name = 'kv_writes'`

const UPDATE_CAP_SQL = `UPDATE app_config SET daily_send_cap = ?1, version = version + 1, updated_by = ?2, updated_at = ?3
WHERE id = 1 AND version = ?4`

export const DAILY_CAP_MAX = 100

type CapRow = { daily_cap: number; daily_send_cap: number | null; version: number }
type ProviderRow = {
  mail_paused_until: number | null
  provider_health: ProviderHealth
  provider_detail: string | null
}

export type QuotaSnapshot = QuotaUsage & {
  kvWritesToday: number
  capOverride: number | null
  capVersion: number
}

export async function loadQuota(
  deps: Pick<BaseDeps, 'db' | 'config'>,
  now: number,
): Promise<QuotaSnapshot> {
  const { db, config } = deps
  const day = utcDay(now)
  const [usage, cap, provider, kv] = await db.batch([
    db.prepare(QUOTA_USAGE_SQL).bind(day),
    db.prepare(QUOTA_CAP_SQL).bind(config.dailySendCapDefault),
    db.prepare(PROVIDER_STATE_SQL),
    db.prepare(KV_WRITES_SQL).bind(day),
  ])
  const byKind = Object.fromEntries(MESSAGE_KINDS.map((kind) => [kind, 0])) as Record<
    MessageKind,
    number
  >
  for (const row of usage.results as { kind: MessageKind; used: number }[])
    byKind[row.kind] = row.used
  const sentToday = MESSAGE_KINDS.reduce((sum, kind) => sum + byKind[kind], 0)
  const capRow = cap.results[0] as CapRow | undefined
  const dailyCap = capRow?.daily_cap ?? config.dailySendCapDefault
  const state = provider.results[0] as ProviderRow | undefined
  const pausedUntil = state?.mail_paused_until ?? null
  const paused = pausedUntil !== null && pausedUntil > now
  const health = state?.provider_health ?? 'ok'
  return {
    day,
    sentToday,
    dailyCap,
    remaining: Math.max(0, dailyCap - sentToday),
    byKind,
    outreachSentToday: byKind.outreach + byKind.hunt,
    resetsAt: nextUtcMidnight(now),
    pausedUntil: paused ? pausedUntil : null,
    pauseReason: paused && health !== 'ok' ? health : null,
    providerDetail: state?.provider_detail ?? null,
    kvWritesToday: (kv.results[0] as { value: number } | undefined)?.value ?? 0,
    capOverride: capRow?.daily_send_cap ?? null,
    capVersion: capRow?.version ?? 1,
  }
}

function toMailConfig(deps: Pick<BaseDeps, 'config'>, snapshot: QuotaSnapshot): TMailConfig {
  return {
    daily_send_cap: snapshot.capOverride,
    effective_daily_send_cap: snapshot.dailyCap,
    default_daily_send_cap: deps.config.dailySendCapDefault,
    max: DAILY_CAP_MAX,
    version: snapshot.capVersion,
  }
}

const updateConfigSchema = z.object({
  daily_send_cap: z.number().int().min(0).max(DAILY_CAP_MAX).nullable(),
  version: z.number().int().min(1),
})

async function getConfig(c: AppContext): Promise<Response> {
  const { deps } = c.var
  return ok(c, toMailConfig(deps, await loadQuota(deps, deps.clock.now())))
}

function capSummary(name: string, cap: number | null, fallback: number): string {
  if (cap === null) return `${name} reset the daily send cap to the default (${fallback})`
  if (cap === 0) return `${name} set the daily send cap to 0, which stops all sending`
  return `${name} set the daily send cap to ${cap}`
}

async function updateConfig(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const input = await readJson(c, updateConfigSchema, { mode: 'api' })
  const { deps } = c.var
  const { db } = deps
  const now = deps.clock.now()
  // The audit runs first and checks the version the update requires, so both apply or neither does.
  const [, updated] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'settings.cap_changed',
        subjectType: 'config',
        summary: capSummary(
          displayName(user),
          input.daily_send_cap,
          deps.config.dailySendCapDefault,
        ),
        detail: { daily_send_cap: input.daily_send_cap },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      'EXISTS (SELECT 1 FROM app_config WHERE id = 1 AND version = ?)',
      [input.version],
    ),
    db.prepare(UPDATE_CAP_SQL).bind(input.daily_send_cap, user.id, now, input.version),
  ])
  const snapshot = await loadQuota(deps, now)
  if ((updated.meta.changes ?? 0) === 0) {
    throw apiError('version_conflict', 'the sending settings changed; reload and try again', {
      current_version: snapshot.capVersion,
    })
  }
  return ok(c, toMailConfig(deps, snapshot))
}

async function getQuota(c: AppContext): Promise<Response> {
  const { deps } = c.var
  const now = deps.clock.now()
  const [snapshot, core] = await Promise.all([loadQuota(deps, now), deps.leads.settingsCore()])
  const body: TQuota = {
    day: snapshot.day,
    sent_today: snapshot.sentToday,
    daily_cap: snapshot.dailyCap,
    remaining: snapshot.remaining,
    outreach_sent_today: snapshot.outreachSentToday,
    outreach_daily_limit: core.outreachDailyLimit,
    resets_at: isoFromMs(snapshot.resetsAt),
    paused_until: isoFromMs(snapshot.pausedUntil),
    pause_reason: snapshot.pauseReason,
    by_kind: snapshot.byKind,
    provider_detail: snapshot.providerDetail,
    kv: {
      writes_today: snapshot.kvWritesToday,
      upload_ceiling: KV_UPLOAD_CEILING,
      inbound_ceiling: KV_INBOUND_CEILING,
    },
  }
  return ok(c, body)
}

export function registerQuotaRoutes(router: AppHono): void {
  router.get('/api/mail/config', getConfig)
  router.put('/api/mail/config', updateConfig)
  methodGuard(router, '/api/mail/config', ['GET', 'PUT'])
  router.get('/api/mail/quota', getQuota)
  methodGuard(router, '/api/mail/quota', ['GET'])
}
