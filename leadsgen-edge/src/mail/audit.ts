import type { SendHookContext } from '../contracts/mail'
import {
  AUDIT_COLUMNS,
  AUDIT_SUMMARY_MAX,
  auditRow,
  guardedAuditStatement,
  type AuditActor,
  type AuditEntry,
  type AuditValue,
} from '../lib/audit'
import { HOOK_GUARD_CONDITION } from '../lib/d1'

export function auditIfMessage(
  db: D1Database,
  entry: AuditEntry,
  guard: { messageId: string; status: string; updatedAt: number },
): D1PreparedStatement {
  return guardedAuditStatement(db, entry, HOOK_GUARD_CONDITION, [
    guard.messageId,
    guard.status,
    guard.updatedAt,
  ])
}

// For campaign events written where the campaign row was not loaded (cron, webhooks): the summary is
// `before || name || after`, read from the row the guard matches, so it can always name the campaign.
const CAMPAIGN_AUDIT_INSERT_SELECT = `INSERT INTO audit_log (${AUDIT_COLUMNS})
SELECT ?, ?, ?, ?, ?, 'campaign', c.id, substr(? || c.name || ?, 1, ${AUDIT_SUMMARY_MAX}), ?, ?, ?
FROM campaigns c WHERE c.id = ?`

export type CampaignAuditEntry = Omit<AuditEntry, 'summary' | 'subjectType' | 'subjectId'> & {
  campaignId: string
  summaryBefore: string
  summaryAfter: string
}

// `condition` is about the campaign row `c` and uses plain `?` placeholders bound after the id.
export function campaignAuditWhere(
  db: D1Database,
  entry: CampaignAuditEntry,
  condition: string,
  params: readonly AuditValue[],
): D1PreparedStatement {
  // The summary comes from SQL; the row supplies the other columns, clipped like every audit row.
  const row = auditRow({ ...entry, summary: '' })
  return db
    .prepare(`${CAMPAIGN_AUDIT_INSERT_SELECT} AND ${condition}`)
    .bind(
      row.at,
      row.actorType,
      row.actorUserId,
      row.actorEmail,
      row.action,
      entry.summaryBefore,
      entry.summaryAfter,
      row.detailJson,
      row.ip,
      row.requestId,
      entry.campaignId,
      ...params,
    )
}

export function actorFor(createdBy: SendHookContext['createdBy']): AuditActor {
  return createdBy === null
    ? { type: 'system' }
    : { type: 'user', userId: createdBy.id, email: createdBy.email }
}

export function quoted(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return `"${flat.length > max ? `${flat.slice(0, max - 1)}…` : flat}"`
}

export function describeRecipients(addresses: readonly string[]): string {
  if (addresses.length === 0) return 'no recipients'
  const others = addresses.length - 1
  if (others === 0) return addresses[0]
  return `${addresses[0]} and ${others} ${others === 1 ? 'other' : 'others'}`
}
