export type AuditAction =
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.logout'
  | 'auth.password_changed'
  | 'auth.user_seeded'
  | 'auth.user_disabled'
  | 'mail.sent'
  | 'mail.failed'
  | 'mail.scheduled'
  | 'mail.canceled'
  | 'mail.retried'
  | 'mail.paused'
  | 'inbox.received'
  | 'inbox.forward_failed'
  | 'campaign.created'
  | 'campaign.updated'
  | 'campaign.deleted'
  | 'campaign.recipients_uploaded'
  | 'campaign.recipients_cleared'
  | 'campaign.launched'
  | 'campaign.paused'
  | 'campaign.auto_paused'
  | 'campaign.resumed'
  | 'campaign.canceled'
  | 'campaign.completed'
  | 'campaign.test_sent'
  | 'outreach.applied'
  | 'outreach.skipped'
  | 'outreach.reset'
  | 'outreach.hunt_started'
  | 'outreach.hunt_finished'
  | 'outreach.hunt_canceled'
  | 'settings.profile_updated'
  | 'settings.resume_uploaded'
  | 'settings.resume_removed'
  | 'settings.identity_created'
  | 'settings.identity_updated'
  | 'settings.identity_deleted'
  | 'settings.suppression_added'
  | 'settings.suppression_removed'
  | 'settings.cap_changed'
  | 'settings.template_created'
  | 'settings.template_updated'
  | 'settings.template_deleted'

export type AuditSubjectType =
  | 'user'
  | 'message'
  | 'inbound'
  | 'campaign'
  | 'template'
  | 'identity'
  | 'suppression'
  | 'application'
  | 'hunt'
  | 'profile'
  | 'config'

export type AuditActor =
  { type: 'user'; userId: string; email: string } | { type: 'system' } | { type: 'webhook' }

export type AuditEntry = {
  at: number
  actor: AuditActor
  action: AuditAction
  subjectType?: AuditSubjectType
  subjectId?: string
  // A human sentence shown in Activity; never a body, password, token or attachment content.
  summary: string
  detail?: Record<string, unknown>
  ip?: string | null
  requestId?: string | null
}

export const AUDIT_SUMMARY_MAX = 500
export const AUDIT_DETAIL_MAX = 4096

export type AuditValue = string | number | null

// One audit_log row as bound values, clipped to the column limits. Statements that compute a column
// in SQL (a campaign name, a removed-row count) bind the other fields from here.
export type AuditRow = {
  at: number
  actorType: AuditActor['type']
  actorUserId: string | null
  actorEmail: string | null
  action: AuditAction
  subjectType: AuditSubjectType | null
  subjectId: string | null
  summary: string
  detailJson: string | null
  ip: string | null
  requestId: string | null
}

export const AUDIT_COLUMNS = `at, actor_type, actor_user_id, actor_email, action, subject_type,
  subject_id, summary, detail_json, ip, request_id`

const AUDIT_INSERT = `INSERT INTO audit_log (${AUDIT_COLUMNS})
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`

const GUARDED_AUDIT_INSERT = `INSERT INTO audit_log (${AUDIT_COLUMNS})
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11
WHERE `

function clip(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined || value === '') return null
  return value.length > max ? value.slice(0, max) : value
}

function detailJson(detail: Record<string, unknown> | undefined): string | null {
  if (detail === undefined) return null
  const json = JSON.stringify(detail)
  return json.length <= AUDIT_DETAIL_MAX ? json : JSON.stringify({ truncated: true })
}

export function auditRow(entry: AuditEntry): AuditRow {
  const actor = entry.actor
  return {
    at: entry.at,
    actorType: actor.type,
    actorUserId: actor.type === 'user' ? actor.userId : null,
    actorEmail: actor.type === 'user' ? clip(actor.email, 254) : null,
    action: entry.action,
    subjectType: entry.subjectType ?? null,
    subjectId: clip(entry.subjectId, 128),
    summary: clip(entry.summary.trim(), AUDIT_SUMMARY_MAX) ?? entry.action,
    detailJson: detailJson(entry.detail),
    ip: clip(entry.ip, 64),
    requestId: clip(entry.requestId, 64),
  }
}

// In AUDIT_COLUMNS order, for ?1 to ?11.
function auditValues(entry: AuditEntry): AuditValue[] {
  const row = auditRow(entry)
  return [
    row.at,
    row.actorType,
    row.actorUserId,
    row.actorEmail,
    row.action,
    row.subjectType,
    row.subjectId,
    row.summary,
    row.detailJson,
    row.ip,
    row.requestId,
  ]
}

export function auditStatement(db: D1Database, entry: AuditEntry): D1PreparedStatement {
  return db.prepare(AUDIT_INSERT).bind(...auditValues(entry))
}

// Writes the row only when `condition` holds as the statement runs. A batch runs in order inside one
// transaction, so placed just before a guarded change with that change's own WHERE as the condition
// (or after a finalize, with the hook guard), the row exists exactly when the change applied.
// `condition` is a SQL boolean expression; its parameters come after the 11 audit values, either
// numbered from ?12 or as plain `?` placeholders bound in order.
export function guardedAuditStatement(
  db: D1Database,
  entry: AuditEntry,
  condition: string,
  params: readonly AuditValue[],
): D1PreparedStatement {
  return db.prepare(GUARDED_AUDIT_INSERT + condition).bind(...auditValues(entry), ...params)
}
