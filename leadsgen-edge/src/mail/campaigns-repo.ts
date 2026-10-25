import type {
  TAttachmentMeta,
  TCampaign,
  TCampaignCounts,
  TCampaignStatus,
  TCampaignSummary,
  TDeliveryStatus,
  TRecipientStatus,
} from '../contracts/api'
import type { BaseDeps } from '../deps'
import { isoFromMs, utcDay } from '../lib/time'
import { userRef } from './api-helpers'
import {
  BUILT_IN_VARIABLES,
  templateVariablesOf,
  type CampaignTemplate,
  type RecipientValues,
} from './render'
import { CAP_USAGE_SQL, type CapRow } from './send-message'
import { parseStringRecord } from './stored-json'

// Campaign transitions (DESIGN 7.8), verbatim from the validated set.
export const CAMPAIGN_LAUNCH_SQL = `UPDATE campaigns
SET status = CASE WHEN ?3 > ?4 THEN 'scheduled' ELSE 'running' END,
    start_at = ?3, launched_at = ?4, version = version + 1, updated_at = ?4
WHERE id = ?1 AND status = 'draft' AND version = ?2 AND recipients_total > 0`

export const CAMPAIGN_ACTIVATE_DUE_SQL = `UPDATE campaigns SET status = 'running', updated_at = ?1
WHERE status = 'scheduled' AND start_at <= ?1
RETURNING id`

export const CAMPAIGN_PAUSE_SQL = `UPDATE campaigns SET status = 'paused', paused_reason = ?2, version = version + 1, updated_at = ?3
WHERE id = ?1 AND status IN ('running', 'scheduled')`

export const CAMPAIGN_RESUME_SQL = `UPDATE campaigns
SET status = CASE WHEN start_at > ?2 THEN 'scheduled' ELSE 'running' END,
    paused_reason = NULL, version = version + 1, updated_at = ?2
WHERE id = ?1 AND status = 'paused'`

// Not part of the design statement: an automatic pause only lifts with acknowledge (?3 = 1), even if it
// landed between the request's read and this update.
export const CAMPAIGN_RESUME_GUARDED_SQL = `${CAMPAIGN_RESUME_SQL} AND (paused_reason = 'user' OR ?3 = 1)`

export const CAMPAIGN_COMPLETE_SQL = `UPDATE campaigns SET status = 'completed', completed_at = ?2, updated_at = ?2
WHERE id = ?1 AND status = 'running'
  AND NOT EXISTS (SELECT 1 FROM campaign_recipients WHERE campaign_id = ?1 AND status IN ('pending', 'queued'))
  AND NOT EXISTS (SELECT 1 FROM messages WHERE campaign_id = ?1 AND kind = 'campaign'
                  AND status IN ('scheduled', 'queued', 'sending'))`

export const CAMPAIGN_CANCEL_CAMPAIGN_SQL = `UPDATE campaigns SET status = 'canceled', paused_reason = NULL, canceled_at = ?2, version = version + 1,
  updated_at = ?2
WHERE id = ?1 AND status IN ('draft', 'scheduled', 'running', 'paused')`

export const CAMPAIGN_CANCEL_PENDING_SQL = `UPDATE campaign_recipients SET status = 'canceled', updated_at = ?2
WHERE campaign_id = ?1 AND status = 'pending'
  AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'canceled' AND canceled_at = ?2)`

export const CAMPAIGN_CANCEL_MESSAGES_SQL = `UPDATE messages SET status = 'canceled', canceled_at = ?2, next_attempt_at = NULL, updated_at = ?2
WHERE campaign_id = ?1 AND kind = 'campaign' AND status IN ('scheduled', 'queued')
  AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'canceled' AND canceled_at = ?2)`

export const CAMPAIGN_CANCEL_QUEUED_SQL = `UPDATE campaign_recipients SET status = 'canceled', updated_at = ?2
WHERE campaign_id = ?1 AND status = 'queued'
  AND message_id IN (SELECT id FROM messages WHERE campaign_id = ?1 AND status = 'canceled')
  AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'canceled' AND canceled_at = ?2)`

export const CAMPAIGN_MISSING_COUNT_SQL = `SELECT COUNT(*) AS missing FROM campaign_recipients
WHERE campaign_id = ?1 AND status = 'pending'
  AND trim(COALESCE(json_extract(variables_json, '$.' || ?2), '')) = ''`

export const CAMPAIGN_SKIP_MISSING_SQL = `UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'missing_variables', updated_at = ?3
WHERE campaign_id = ?1 AND status = 'pending'
  AND trim(COALESCE(json_extract(variables_json, '$.' || ?2), '')) = ''`

// Not part of the design statement: the skips run before campaign_launch in its batch, so they repeat
// the launch's precondition and a launch that loses a race skips nobody.
export const CAMPAIGN_SKIP_MISSING_GUARDED_SQL = `${CAMPAIGN_SKIP_MISSING_SQL}
  AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'draft' AND version = ?4)`

export const CAMPAIGN_PENDING_RECIPIENTS_SQL = `SELECT id, email, name, variables_json FROM campaign_recipients
WHERE campaign_id = ?1 AND status = 'pending'
ORDER BY position
LIMIT ?2`

export const CAMPAIGN_MATERIALIZE_ATTACHMENTS_SQL = `INSERT INTO message_attachments (message_id, attachment_id, position)
SELECT ?1, attachment_id, position FROM campaign_attachments
WHERE campaign_id = ?2 AND EXISTS (SELECT 1 FROM messages WHERE id = ?1)`

export type RecipientDataRow = {
  id: string
  email: string
  name: string | null
  variables_json: string
}

const CAMPAIGN_COLUMNS = `c.id, c.name, c.status, c.from_address, c.from_name, c.reply_to, c.subject_template,
  c.body_template, c.include_opt_out, c.opt_out_text, c.throttle_per_minute, c.start_at, c.recipients_total,
  c.paused_reason, c.test_sent_at, c.last_error, c.version, c.created_by, u.email AS created_by_email,
  u.name AS created_by_name, c.created_at, c.updated_at, c.launched_at, c.completed_at, c.canceled_at`

export const SELECT_CAMPAIGN = `SELECT ${CAMPAIGN_COLUMNS} FROM campaigns c LEFT JOIN users u ON u.id = c.created_by`

const COUNT_COLUMNS = `SELECT r.campaign_id, r.status, m.delivery_status, COUNT(*) AS n
FROM campaign_recipients r LEFT JOIN messages m ON m.id = r.message_id`

export const CAMPAIGN_COUNTS_SQL = `${COUNT_COLUMNS}
WHERE r.campaign_id = ?1
GROUP BY r.campaign_id, r.status, m.delivery_status`

// The counts for a list page: `pageIds` is the page's own SELECT of campaign ids.
export function countsForPageSql(pageIds: string): string {
  return `${COUNT_COLUMNS}
WHERE r.campaign_id IN (${pageIds})
GROUP BY r.campaign_id, r.status, m.delivery_status`
}

export const CAMPAIGN_ATTACHMENTS_SQL = `SELECT a.id, a.filename, a.content_type, a.size_bytes
FROM campaign_attachments ca JOIN attachments a ON a.id = ca.attachment_id
WHERE ca.campaign_id = ?1
ORDER BY ca.position`

const RECIPIENT_VARIABLE_KEYS_SQL = `SELECT DISTINCT j.key AS key
FROM campaign_recipients r, json_each(r.variables_json) j
WHERE r.campaign_id = ?1
ORDER BY j.key
LIMIT 100`

export type CampaignRow = {
  id: string
  name: string
  status: TCampaignStatus
  from_address: string
  from_name: string | null
  reply_to: string | null
  subject_template: string
  body_template: string
  include_opt_out: number
  opt_out_text: string
  throttle_per_minute: number
  start_at: number | null
  recipients_total: number
  paused_reason: TCampaignSummary['paused_reason']
  test_sent_at: number | null
  last_error: string | null
  version: number
  created_by: string | null
  created_by_email: string | null
  created_by_name: string | null
  created_at: number
  updated_at: number
  launched_at: number | null
  completed_at: number | null
  canceled_at: number | null
}

export type CountRow = {
  campaign_id: string
  status: TRecipientStatus
  delivery_status: TDeliveryStatus | null
  n: number
}

export function emptyCounts(): TCampaignCounts {
  return {
    total: 0,
    pending: 0,
    queued: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    canceled: 0,
    delivered: 0,
    bounced: 0,
    complained: 0,
  }
}

// Recipient statuses come from the recipient rows; delivery outcomes from the joined message (9.4).
export function countsByCampaign(rows: readonly CountRow[]): Map<string, TCampaignCounts> {
  const byCampaign = new Map<string, TCampaignCounts>()
  for (const row of rows) {
    const counts = byCampaign.get(row.campaign_id) ?? emptyCounts()
    counts.total += row.n
    counts[row.status] += row.n
    if (row.delivery_status === 'delivered') counts.delivered += row.n
    else if (row.delivery_status === 'bounced') counts.bounced += row.n
    else if (row.delivery_status === 'complained') counts.complained += row.n
    byCampaign.set(row.campaign_id, counts)
  }
  return byCampaign
}

export function templateOf(row: CampaignRow): CampaignTemplate {
  return {
    fromAddress: row.from_address,
    fromName: row.from_name,
    subjectTemplate: row.subject_template,
    bodyTemplate: row.body_template,
    includeOptOut: row.include_opt_out === 1,
    optOutText: row.opt_out_text,
  }
}

export function recipientValues(
  row: Pick<RecipientDataRow, 'email' | 'name' | 'variables_json'>,
): RecipientValues {
  return { email: row.email, name: row.name, variables: parseStringRecord(row.variables_json) }
}

export function toCampaignSummary(row: CampaignRow, counts: TCampaignCounts): TCampaignSummary {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    from_address: row.from_address,
    from_name: row.from_name,
    counts,
    start_at: isoFromMs(row.start_at),
    launched_at: isoFromMs(row.launched_at),
    completed_at: isoFromMs(row.completed_at),
    canceled_at: isoFromMs(row.canceled_at),
    paused_reason: row.paused_reason,
    created_by: userRef(row.created_by, row.created_by_email, row.created_by_name),
    created_at: isoFromMs(row.created_at),
    updated_at: isoFromMs(row.updated_at),
  }
}

// 6.3: days_needed is 0 when nothing remains and null when the cap is 0 (nothing can be sent).
export function estimateFor(counts: TCampaignCounts, cap: CapRow): TCampaign['estimate'] {
  const remaining = counts.pending + counts.queued
  const remainingCapToday = Math.max(0, cap.daily_cap - cap.sent_today)
  let daysNeeded: number | null
  if (remaining === 0) daysNeeded = 0
  else if (cap.daily_cap <= 0) daysNeeded = null
  else daysNeeded = 1 + Math.ceil(Math.max(0, remaining - remainingCapToday) / cap.daily_cap)
  return { remaining, remaining_cap_today: remainingCapToday, days_needed: daysNeeded }
}

// Variables a template can use here: the built-ins, the keys the recipients carry, then anything else
// the templates already reference.
export function availableVariables(row: CampaignRow, recipientKeys: readonly string[]): string[] {
  return [
    ...new Set<string>([
      ...BUILT_IN_VARIABLES,
      ...recipientKeys,
      ...templateVariablesOf(templateOf(row)),
    ]),
  ]
}

export async function loadCampaignRow(db: D1Database, id: string): Promise<CampaignRow | null> {
  return db.prepare(`${SELECT_CAMPAIGN} WHERE c.id = ?1`).bind(id).first<CampaignRow>()
}

export async function loadCampaign(
  deps: Pick<BaseDeps, 'db' | 'config'>,
  id: string,
  now: number,
): Promise<TCampaign | null> {
  const { db, config } = deps
  const [campaign, attachments, counts, keys, caps] = await db.batch([
    db.prepare(`${SELECT_CAMPAIGN} WHERE c.id = ?1`).bind(id),
    db.prepare(CAMPAIGN_ATTACHMENTS_SQL).bind(id),
    db.prepare(CAMPAIGN_COUNTS_SQL).bind(id),
    db.prepare(RECIPIENT_VARIABLE_KEYS_SQL).bind(id),
    db.prepare(CAP_USAGE_SQL).bind(utcDay(now), config.dailySendCapDefault),
  ])
  const row = campaign.results[0] as CampaignRow | undefined
  if (row === undefined) return null
  const campaignCounts = countsByCampaign(counts.results as CountRow[]).get(id) ?? emptyCounts()
  const cap = (caps.results[0] as CapRow | undefined) ?? {
    sent_today: 0,
    daily_cap: config.dailySendCapDefault,
  }
  return {
    ...toCampaignSummary(row, campaignCounts),
    reply_to: row.reply_to,
    subject_template: row.subject_template,
    body_template: row.body_template,
    include_opt_out: row.include_opt_out === 1,
    opt_out_text: row.opt_out_text,
    throttle_per_minute: row.throttle_per_minute,
    attachments: attachments.results as TAttachmentMeta[],
    variables: availableVariables(
      row,
      (keys.results as { key: string }[]).map((entry) => entry.key),
    ),
    test_sent_at: isoFromMs(row.test_sent_at),
    last_error: row.last_error,
    version: row.version,
    estimate: estimateFor(campaignCounts, cap),
  }
}
