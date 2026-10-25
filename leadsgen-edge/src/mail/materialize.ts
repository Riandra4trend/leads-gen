import type { TickContext } from '../contracts/scheduler'
import type { BaseDeps } from '../deps'
import { CPU_UNITS } from '../lib/budget'
import { errorMessage } from '../lib/errors'
import { utcDay } from '../lib/time'
import type { ProviderHealth } from '../scheduler/heartbeat'
import { mailerReady } from './api-helpers'
import { campaignAuditWhere } from './audit'
import {
  CAMPAIGN_ACTIVATE_DUE_SQL,
  CAMPAIGN_COMPLETE_SQL,
  CAMPAIGN_MATERIALIZE_ATTACHMENTS_SQL,
  CAMPAIGN_PAUSE_SQL,
  CAMPAIGN_PENDING_RECIPIENTS_SQL,
  recipientValues,
  type RecipientDataRow,
} from './campaigns-repo'
import { LOAD_PAUSE_SQL } from './claims'
import { isPaused } from './provider-health'
import { QUOTA_CAP_SQL, QUOTA_USAGE_SQL } from './quota'
import { renderForRecipient, type CampaignTemplate } from './render'

// Materialization statements (DESIGN 7.8), verbatim from the validated set.
export const CAMPAIGNS_RUNNING_SQL = `SELECT c.id, c.from_address, c.from_name, c.reply_to, c.subject_template, c.body_template, c.include_opt_out,
       c.opt_out_text, c.throttle_per_minute, c.created_by,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign'
          AND m.status IN ('queued', 'sending')) AS in_flight
FROM campaigns c
WHERE c.status = 'running'
ORDER BY c.last_materialized_at IS NOT NULL, c.last_materialized_at, c.launched_at
LIMIT 3`

export const UNRESERVED_DUE_COST_SQL = `SELECT COALESCE(SUM(json_array_length(to_json) + json_array_length(cc_json) + json_array_length(bcc_json)), 0) AS cost
FROM messages WHERE status IN ('scheduled', 'queued') AND next_attempt_at <= ?1 AND cap_day IS NULL`

export const CAMPAIGN_BOUNCE_STATS_SQL = `SELECT COUNT(*) AS accepted, COALESCE(SUM(delivery_status = 'bounced'), 0) AS bounced
FROM messages WHERE campaign_id = ?1 AND kind = 'campaign' AND status = 'sent'`

export const CAMPAIGN_MATERIALIZE_MESSAGE_SQL = `INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to, to_json, subject,
  body_text, headers_json, campaign_id, campaign_recipient_id, next_attempt_at, max_attempts, created_by,
  created_at, updated_at)
SELECT ?1, 'campaign', 'queued', 10, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 6, ?12, ?11, ?11
WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ?9 AND status = 'running')
  AND EXISTS (SELECT 1 FROM campaign_recipients WHERE id = ?10 AND status = 'pending')`

export const CAMPAIGN_MATERIALIZE_RECIPIENT_SQL = `UPDATE campaign_recipients SET status = 'queued', message_id = ?2, updated_at = ?3
WHERE id = ?1 AND status = 'pending' AND EXISTS (SELECT 1 FROM messages WHERE id = ?2)`

export const CAMPAIGN_SKIP_RECIPIENT_SQL = `UPDATE campaign_recipients SET status = 'skipped', skip_reason = ?2, updated_at = ?3
WHERE id = ?1 AND status = 'pending'`

export const CAMPAIGN_MARK_MATERIALIZED_SQL = `UPDATE campaigns SET last_materialized_at = ?2 WHERE id = ?1`

// Not a design statement: suppressed_among for exactly the rows campaign_pending_recipients returns,
// so both run in the same read batch (one D1 query per campaign instead of two).
export const PENDING_SUPPRESSED_SQL = `WITH pending(email) AS (
  SELECT email FROM campaign_recipients WHERE campaign_id = ?1 AND status = 'pending' ORDER BY position LIMIT ?2
)
SELECT address FROM suppressions
WHERE address IN (SELECT email FROM pending) OR address IN (SELECT substr(email, instr(email, '@')) FROM pending)`

// campaign_complete's condition, about the campaign row `c` of an audit statement.
const COMPLETABLE = `c.status = 'running'
  AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = c.id AND r.status IN ('pending', 'queued'))
  AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign'
                  AND m.status IN ('scheduled', 'queued', 'sending'))`

// 7.8: a 5% bounce rate pauses a campaign once at least 20 of its messages were accepted.
export const BOUNCE_BRAKE_MIN_ACCEPTED = 20
export const BOUNCE_BRAKE_RATE = 0.05

// Read plus write per campaign, and one spare for the closing completion batch.
const CAMPAIGN_STORAGE = 2
const CAMPAIGN_CHECK = { storage: CAMPAIGN_STORAGE + 1, cpu: CPU_UNITS.materialize }

type RunningCampaign = {
  id: string
  from_address: string
  from_name: string | null
  reply_to: string | null
  subject_template: string
  body_template: string
  include_opt_out: number
  opt_out_text: string
  throttle_per_minute: number
  created_by: string | null
  in_flight: number
}

type StepCounts = {
  activated: number
  running: number
  materialized: number
  skipped: number
  auto_paused: number
  completed: number
}

export function bounceBrakeFires(accepted: number, bounced: number): boolean {
  return accepted >= BOUNCE_BRAKE_MIN_ACCEPTED && bounced / accepted >= BOUNCE_BRAKE_RATE
}

function templateFor(campaign: RunningCampaign): CampaignTemplate {
  return {
    fromAddress: campaign.from_address,
    fromName: campaign.from_name,
    subjectTemplate: campaign.subject_template,
    bodyTemplate: campaign.body_template,
    includeOptOut: campaign.include_opt_out === 1,
    optOutText: campaign.opt_out_text,
  }
}

function autoPause(
  deps: BaseDeps,
  campaignId: string,
  stats: { accepted: number; bounced: number },
  now: number,
): D1PreparedStatement[] {
  const { db } = deps
  const percent = Math.round((stats.bounced / stats.accepted) * 1000) / 10
  // The audit checks campaign_pause's own precondition before it runs, so both apply or neither does.
  return [
    campaignAuditWhere(
      db,
      {
        at: now,
        actor: { type: 'system' },
        action: 'campaign.auto_paused',
        campaignId,
        summaryBefore: 'Campaign "',
        summaryAfter: `" paused automatically: ${stats.bounced} of ${stats.accepted} accepted messages bounced (${percent}%)`,
        detail: { reason: 'bounce_rate', accepted: stats.accepted, bounced: stats.bounced },
      },
      "c.status IN ('running', 'scheduled')",
      [],
    ),
    db.prepare(CAMPAIGN_PAUSE_SQL).bind(campaignId, 'bounce_rate', now),
  ]
}

// One campaign: the bounce brake, then at most `allowance` pending recipients become queued messages
// (or skipped when suppressed) in one batch. A pause or cancel that commits first turns it into a no-op.
async function materializeCampaign(
  deps: BaseDeps,
  campaign: RunningCampaign,
  allowance: number,
  now: number,
  counts: StepCounts,
): Promise<number> {
  const { db, log } = deps
  const [statsRows, pendingRows, suppressedRows] = await db.batch([
    db.prepare(CAMPAIGN_BOUNCE_STATS_SQL).bind(campaign.id),
    db.prepare(CAMPAIGN_PENDING_RECIPIENTS_SQL).bind(campaign.id, allowance),
    db.prepare(PENDING_SUPPRESSED_SQL).bind(campaign.id, allowance),
  ])
  const stats = (statsRows.results[0] as { accepted: number; bounced: number } | undefined) ?? {
    accepted: 0,
    bounced: 0,
  }
  if (bounceBrakeFires(stats.accepted, stats.bounced)) {
    const [, paused] = await db.batch(autoPause(deps, campaign.id, stats, now))
    if ((paused.meta.changes ?? 0) > 0) {
      counts.auto_paused += 1
      log.warn('campaign.auto_paused', {
        campaign_id: campaign.id,
        reason: 'bounce_rate',
        ...stats,
      })
    }
    return 0
  }
  const rows = pendingRows.results as RecipientDataRow[]
  if (rows.length === 0) return 0
  const suppressed = new Set(
    (suppressedRows.results as { address: string }[]).map((r) => r.address),
  )
  const template = templateFor(campaign)
  const statements: D1PreparedStatement[] = []
  const messageStatements: number[] = []
  for (const row of rows) {
    if (suppressed.has(row.email) || suppressed.has(row.email.slice(row.email.indexOf('@')))) {
      statements.push(db.prepare(CAMPAIGN_SKIP_RECIPIENT_SQL).bind(row.id, 'suppressed', now))
      continue
    }
    const messageId = deps.ids.newId('msg')
    const rendered = renderForRecipient(template, recipientValues(row))
    messageStatements.push(statements.length)
    statements.push(
      db
        .prepare(CAMPAIGN_MATERIALIZE_MESSAGE_SQL)
        .bind(
          messageId,
          campaign.from_address,
          campaign.from_name,
          campaign.reply_to,
          JSON.stringify([row.email]),
          rendered.subject,
          rendered.body,
          JSON.stringify(rendered.headers),
          campaign.id,
          row.id,
          now,
          campaign.created_by,
        ),
      db.prepare(CAMPAIGN_MATERIALIZE_ATTACHMENTS_SQL).bind(messageId, campaign.id),
      db.prepare(CAMPAIGN_MATERIALIZE_RECIPIENT_SQL).bind(row.id, messageId, now),
    )
  }
  statements.push(db.prepare(CAMPAIGN_MARK_MATERIALIZED_SQL).bind(campaign.id, now))
  const results = await db.batch(statements)
  const materialized = messageStatements.filter(
    (index) => (results[index].meta.changes ?? 0) > 0,
  ).length
  counts.materialized += materialized
  counts.skipped += rows.length - messageStatements.length
  if (materialized > 0) {
    log.info('campaign.materialized', { campaign_id: campaign.id, count: materialized })
  }
  return materialized
}

function completionStatements(
  deps: BaseDeps,
  campaigns: readonly RunningCampaign[],
  now: number,
): D1PreparedStatement[] {
  const { db } = deps
  // Each audit repeats campaign_complete's condition and runs just before it, so it is written exactly
  // when that campaign completes.
  return campaigns.flatMap((campaign) => [
    campaignAuditWhere(
      db,
      {
        at: now,
        actor: { type: 'system' },
        action: 'campaign.completed',
        campaignId: campaign.id,
        summaryBefore: 'Campaign "',
        summaryAfter: '" completed',
      },
      COMPLETABLE,
      [],
    ),
    db.prepare(CAMPAIGN_COMPLETE_SQL).bind(campaign.id, now),
  ])
}

// campaignStep (7.8): activate due campaigns, materialize within the throttle, the remaining cap and
// the per-tick send limit, then complete every running campaign that has nothing left to do.
export async function runCampaignStep(t: TickContext): Promise<void> {
  const { deps, budget, now } = t
  const { db, config, log } = deps
  const counts: StepCounts = {
    activated: 0,
    running: 0,
    materialized: 0,
    skipped: 0,
    auto_paused: 0,
    completed: 0,
  }
  t.summary.steps.campaigns = counts
  if (!budget.take('storage')) return
  const [activated, running, usage, caps, unreserved, pauses] = await db.batch([
    db.prepare(CAMPAIGN_ACTIVATE_DUE_SQL).bind(now),
    db.prepare(CAMPAIGNS_RUNNING_SQL),
    db.prepare(QUOTA_USAGE_SQL).bind(utcDay(now)),
    db.prepare(QUOTA_CAP_SQL).bind(config.dailySendCapDefault),
    db.prepare(UNRESERVED_DUE_COST_SQL).bind(now),
    db.prepare(LOAD_PAUSE_SQL),
  ])
  counts.activated = activated.results.length
  const campaigns = running.results as RunningCampaign[]
  counts.running = campaigns.length
  if (campaigns.length === 0) return

  const sentToday = (usage.results as { used: number }[]).reduce((sum, row) => sum + row.used, 0)
  const dailyCap =
    (caps.results[0] as { daily_cap: number } | undefined)?.daily_cap ?? config.dailySendCapDefault
  const unreservedCost = (unreserved.results[0] as { cost: number } | undefined)?.cost ?? 0
  const pause = pauses.results[0] as
    { mail_paused_until: number | null; provider_health: ProviderHealth } | undefined
  const paused = isPaused(
    {
      mailPausedUntil: pause?.mail_paused_until ?? null,
      providerHealth: pause?.provider_health ?? 'ok',
    },
    now,
  )
  // While sending is paused or impossible, nothing new is queued; completion still runs.
  if (!paused && mailerReady(deps)) {
    const capLeft = dailyCap - sentToday - unreservedCost
    let materializedThisTick = 0
    for (const campaign of campaigns) {
      if (!budget.canAfford(CAMPAIGN_CHECK)) break
      const allowance = Math.min(
        campaign.throttle_per_minute - campaign.in_flight,
        capLeft - materializedThisTick,
        config.sendPerTick - materializedThisTick,
      )
      if (allowance <= 0) continue
      budget.takeAll({ storage: CAMPAIGN_STORAGE, cpu: CPU_UNITS.materialize })
      try {
        materializedThisTick += await materializeCampaign(deps, campaign, allowance, now, counts)
      } catch (error) {
        t.summary.errors.push({
          step: 'campaigns',
          message: `${campaign.id}: ${errorMessage(error)}`.slice(0, 500),
        })
        log.error('campaign.materialize_failed', { campaign_id: campaign.id, error })
      }
    }
  }

  if (!budget.take('storage')) return
  const results = await db.batch(completionStatements(deps, campaigns, now))
  campaigns.forEach((campaign, index) => {
    if ((results[index * 2 + 1].meta.changes ?? 0) > 0) {
      counts.completed += 1
      log.info('campaign.completed', { campaign_id: campaign.id })
    }
  })
}
