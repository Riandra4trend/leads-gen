import type { ProviderResult } from '../contracts/mail'
import { auditStatement } from '../lib/audit'
import type { Logger } from '../lib/log'
import { firstOfNextUtcMonth, isoFromMs, MINUTE_MS, nextUtcMidnight } from '../lib/time'
import type { ProviderHealth } from '../scheduler/heartbeat'

export const PROVIDER_HEALTH_UPDATE_SQL = `UPDATE scheduler_state SET provider_health = ?1, provider_detail = ?2, mail_paused_until = ?3, updated_at = ?4
WHERE id = 1`

export const CONFIG_PAUSE_MS = 30 * MINUTE_MS
const PROVIDER_DETAIL_MAX = 1000

export type ProviderState = { mailPausedUntil: number | null; providerHealth: ProviderHealth }

export type HealthChange = {
  health: ProviderHealth
  detail: string | null
  pausedUntil: number | null
}

export function isPaused(state: ProviderState, now: number): boolean {
  return state.mailPausedUntil !== null && state.mailPausedUntil > now
}

function usageDetail(quota: { daily: number | null; monthly: number | null }): string | null {
  const parts: string[] = []
  if (quota.daily !== null) parts.push(`${quota.daily} today`)
  if (quota.monthly !== null) parts.push(`${quota.monthly} this month`)
  return parts.length === 0 ? null : `Resend usage: ${parts.join(', ')}`
}

// 7.13: a config rejection pauses sending for 30 minutes, a quota 429 until the quota resets, and any
// accepted send clears the pause. Everything else leaves the provider state alone.
export function healthChangeFor(
  result: ProviderResult,
  now: number,
  current: ProviderState,
): HealthChange | null {
  if (result.kind === 'accepted') {
    const detail = usageDetail(result.quota)
    const unchanged =
      current.providerHealth === 'ok' && current.mailPausedUntil === null && detail === null
    return unchanged ? null : { health: 'ok', detail, pausedUntil: null }
  }
  if (result.kind !== 'rejected') return null
  if (result.failureClass === 'config') {
    return {
      health: 'config_error',
      detail: result.message.slice(0, PROVIDER_DETAIL_MAX),
      pausedUntil: now + CONFIG_PAUSE_MS,
    }
  }
  if (result.failureClass === 'quota') {
    return {
      health: 'quota_exhausted',
      detail: result.message.slice(0, PROVIDER_DETAIL_MAX),
      pausedUntil:
        result.quotaScope === 'monthly' ? firstOfNextUtcMonth(now) : nextUtcMidnight(now),
    }
  }
  return null
}

function pauseSummary(change: HealthChange): string {
  const until = isoFromMs(change.pausedUntil ?? 0)
  return change.health === 'quota_exhausted'
    ? `Sending paused until ${until}: the Resend quota is exhausted`
    : `Sending paused until ${until}: Resend rejected the API key or sender configuration`
}

export function providerHealthStatements(
  db: D1Database,
  change: HealthChange,
  current: ProviderState,
  now: number,
  log: Logger,
): D1PreparedStatement[] {
  const statements = [
    db
      .prepare(PROVIDER_HEALTH_UPDATE_SQL)
      .bind(change.health, change.detail, change.pausedUntil, now),
  ]
  if (change.health !== current.providerHealth) {
    log.warn('provider.health_changed', { from: current.providerHealth, to: change.health })
  }
  const newlyPaused =
    change.pausedUntil !== null &&
    (!isPaused(current, now) || change.health !== current.providerHealth)
  if (newlyPaused) {
    statements.push(
      auditStatement(db, {
        at: now,
        actor: { type: 'system' },
        action: 'mail.paused',
        subjectType: 'config',
        summary: pauseSummary(change),
        detail: { provider_health: change.health, paused_until: isoFromMs(change.pausedUntil) },
      }),
    )
  }
  return statements
}
