import type { TProfile, TUserRef } from '../contracts/api'
import { OUTREACH_TEMPLATE_VARIABLES, type TProfileInput } from '../contracts/profile'
import { isoFromMs } from '../lib/time'
import type { ProfileReader, ProfileSnapshot } from './ports'
import type { Highlight } from './types'

export const HIGHLIGHTS_JSON_MAX = 65_536

export type ProfileRow = {
  applicant_name: string
  applicant_email: string
  portfolio: string | null
  max_highlights: number
  highlights_json: string
  template_subject: string
  template_body: string
  daily_limit: number
  min_delay_secs: number
  max_delay_secs: number
  sender_address: string
  sender_name: string | null
  resume_attachment_id: string | null
  version: number
  updated_by: string | null
  updated_at: number
  resume_kv_key: string | null
  resume_filename: string | null
  resume_content_type: string | null
  resume_size_bytes: number | null
  resume_created_at: number | null
  updated_by_email: string | null
  updated_by_name: string | null
}

export const PROFILE_ROW_SQL = `SELECT p.applicant_name, p.applicant_email, p.portfolio, p.max_highlights, p.highlights_json,
  p.template_subject, p.template_body, p.daily_limit, p.min_delay_secs, p.max_delay_secs,
  p.sender_address, p.sender_name, p.resume_attachment_id, p.version, p.updated_by, p.updated_at,
  a.kv_key AS resume_kv_key, a.filename AS resume_filename, a.content_type AS resume_content_type,
  a.size_bytes AS resume_size_bytes, a.created_at AS resume_created_at,
  u.email AS updated_by_email, u.name AS updated_by_name
FROM outreach_profile p
LEFT JOIN attachments a ON a.id = p.resume_attachment_id
LEFT JOIN users u ON u.id = p.updated_by
WHERE p.id = 1`

export const PROFILE_UPDATE_SQL = `UPDATE outreach_profile
SET applicant_name = ?2, applicant_email = ?3, portfolio = ?4, max_highlights = ?5, highlights_json = ?6,
    template_subject = ?7, template_body = ?8, daily_limit = ?9, min_delay_secs = ?10, max_delay_secs = ?11,
    sender_address = ?12, sender_name = ?13, version = version + 1, updated_by = ?14, updated_at = ?15
WHERE id = 1 AND version = ?1`

export const RESUME_INSERT_SQL = `INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes,
  created_by, created_at)
VALUES (?1, ?2, 'resume', 'base64', ?3, ?4, ?5, ?6, ?7)`

export const RESUME_SWITCH_SQL = `UPDATE outreach_profile
SET resume_attachment_id = ?1, version = version + 1, updated_by = ?2, updated_at = ?3
WHERE id = 1`

export const RESUME_CLEAR_SQL = `UPDATE outreach_profile
SET resume_attachment_id = NULL, version = version + 1, updated_by = ?2, updated_at = ?3
WHERE id = 1 AND resume_attachment_id = ?1`

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseHighlights(json: string): Highlight[] {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return []
  }
  if (!Array.isArray(value)) return []
  return value.filter(isRecord).map((entry) => ({
    text: typeof entry.text === 'string' ? entry.text : '',
    keywords: Array.isArray(entry.keywords)
      ? entry.keywords.filter((keyword): keyword is string => typeof keyword === 'string')
      : [],
    pinned: entry.pinned === true,
  }))
}

export function highlightsJson(input: TProfileInput): string {
  return JSON.stringify(
    input.applicant.highlights.map(({ text, keywords, pinned }) => ({ text, keywords, pinned })),
  )
}

export function snapshotOf(row: ProfileRow): ProfileSnapshot {
  return {
    applicant: {
      name: row.applicant_name,
      email: row.applicant_email,
      portfolio: row.portfolio,
      highlights: parseHighlights(row.highlights_json),
      max_highlights: row.max_highlights,
    },
    template: { subject: row.template_subject, body: row.template_body },
    dailyLimit: row.daily_limit,
    senderAddress: row.sender_address,
    senderName: row.sender_name,
    resume:
      row.resume_attachment_id === null
        ? null
        : {
            attachmentId: row.resume_attachment_id,
            filename: row.resume_filename ?? 'resume.pdf',
            contentType: row.resume_content_type ?? 'application/octet-stream',
            sizeBytes: row.resume_size_bytes ?? 0,
            uploadedAt: row.resume_created_at ?? 0,
          },
    version: row.version,
  }
}

function userRef(row: ProfileRow): TUserRef {
  if (row.updated_by === null) return null
  return { id: row.updated_by, email: row.updated_by_email ?? '', name: row.updated_by_name }
}

export function toTProfile(row: ProfileRow): TProfile {
  const snapshot = snapshotOf(row)
  return {
    applicant: {
      name: snapshot.applicant.name,
      email: snapshot.applicant.email,
      portfolio: snapshot.applicant.portfolio,
      max_highlights: snapshot.applicant.max_highlights,
      highlights: snapshot.applicant.highlights,
    },
    template: { subject: row.template_subject, body: row.template_body },
    outreach: {
      daily_limit: row.daily_limit,
      min_delay_secs: row.min_delay_secs,
      max_delay_secs: row.max_delay_secs,
    },
    sender: { address: row.sender_address, name: row.sender_name },
    resume:
      snapshot.resume === null
        ? null
        : {
            id: snapshot.resume.attachmentId,
            filename: snapshot.resume.filename,
            content_type: snapshot.resume.contentType,
            size_bytes: snapshot.resume.sizeBytes,
            uploaded_at: isoFromMs(snapshot.resume.uploadedAt),
          },
    variables: [...OUTREACH_TEMPLATE_VARIABLES],
    version: row.version,
    updated_at: row.updated_at === 0 ? null : isoFromMs(row.updated_at),
    updated_by: userRef(row),
  }
}

export function profileRowStatement(db: D1Database): D1PreparedStatement {
  return db.prepare(PROFILE_ROW_SQL)
}

export async function readProfileRow(db: D1Database): Promise<ProfileRow> {
  const row = await profileRowStatement(db).first<ProfileRow>()
  if (row === null) throw new Error('outreach_profile row 1 is missing')
  return row
}

export function profileReader(db: D1Database): ProfileReader {
  return { snapshot: async () => snapshotOf(await readProfileRow(db)) }
}

export function profileUpdateStatement(
  db: D1Database,
  input: TProfileInput,
  expectedVersion: number,
  userId: string,
  now: number,
): D1PreparedStatement {
  return db
    .prepare(PROFILE_UPDATE_SQL)
    .bind(
      expectedVersion,
      input.applicant.name,
      input.applicant.email,
      input.applicant.portfolio,
      input.applicant.max_highlights,
      highlightsJson(input),
      input.template.subject,
      input.template.body,
      input.outreach.daily_limit,
      input.outreach.min_delay_secs,
      input.outreach.max_delay_secs,
      input.sender.address,
      input.sender.name,
      userId,
      now,
    )
}
