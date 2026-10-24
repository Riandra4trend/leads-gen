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

const AUDIT_INSERT = `INSERT INTO audit_log (at, actor_type, actor_user_id, actor_email, action, subject_type,
  subject_id, summary, detail_json, ip, request_id)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`

function clip(value: string | null | undefined, max: number): string | null {
  if (value === null || value === undefined || value === '') return null
  return value.length > max ? value.slice(0, max) : value
}

function detailJson(detail: Record<string, unknown> | undefined): string | null {
  if (detail === undefined) return null
  const json = JSON.stringify(detail)
  return json.length <= AUDIT_DETAIL_MAX ? json : JSON.stringify({ truncated: true })
}

export function auditStatement(db: D1Database, entry: AuditEntry): D1PreparedStatement {
  const actor = entry.actor
  const summary = clip(entry.summary.trim(), AUDIT_SUMMARY_MAX) ?? entry.action
  return db
    .prepare(AUDIT_INSERT)
    .bind(
      entry.at,
      actor.type,
      actor.type === 'user' ? actor.userId : null,
      actor.type === 'user' ? clip(actor.email, 254) : null,
      entry.action,
      entry.subjectType ?? null,
      clip(entry.subjectId, 128),
      summary,
      detailJson(entry.detail),
      clip(entry.ip, 64),
      clip(entry.requestId, 64),
    )
}
