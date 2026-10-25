import type { TProfileInput } from '../../src/contracts/profile.ts'
import { sqlInteger, sqlNullableText, sqlString, sqlText } from './sql-literal.mts'

export type ResumeRow = { id: string; filename: string; contentType: string; sizeBytes: number }

export type ProfileImport = {
  profile: TProfileInput
  resume: ResumeRow | null
  now: number
  day: string
}

export const resumeKvKey = (attachmentId: string): string => `att/${attachmentId}`

function resumeInsert(resume: ResumeRow, now: number): string {
  return [
    'INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_by,',
    '  created_at)',
    `VALUES (${sqlString(resume.id)}, ${sqlString(resumeKvKey(resume.id))}, 'resume', 'base64',`,
    `  ${sqlText(resume.filename)}, ${sqlString(resume.contentType)}, ${sqlInteger(resume.sizeBytes)}, NULL,`,
    `  ${sqlInteger(now)})`,
  ].join('\n')
}

function profileUpdate({ profile, resume, now }: ProfileImport): string {
  const { applicant, template, outreach, sender } = profile
  const assignments = [
    `applicant_name = ${sqlText(applicant.name)}`,
    `applicant_email = ${sqlText(applicant.email)}`,
    `portfolio = ${sqlNullableText(applicant.portfolio)}`,
    `max_highlights = ${sqlInteger(applicant.max_highlights)}`,
    `highlights_json = ${sqlText(JSON.stringify(applicant.highlights))}`,
    `template_subject = ${sqlText(template.subject)}`,
    `template_body = ${sqlText(template.body)}`,
    `daily_limit = ${sqlInteger(outreach.daily_limit)}`,
    `min_delay_secs = ${sqlInteger(outreach.min_delay_secs)}`,
    `max_delay_secs = ${sqlInteger(outreach.max_delay_secs)}`,
    `sender_address = ${sqlText(sender.address)}`,
    `sender_name = ${sqlNullableText(sender.name)}`,
    ...(resume === null ? [] : [`resume_attachment_id = ${sqlString(resume.id)}`]),
    'version = version + 1',
    'updated_by = NULL',
    `updated_at = ${sqlInteger(now)}`,
  ]
  return `UPDATE outreach_profile SET\n  ${assignments.join(',\n  ')}\nWHERE id = 1`
}

// The resume is written to KV before these statements run, so the day's KV write is counted here.
function kvWriteCount(day: string): string {
  return [
    `INSERT INTO daily_counters (day, name, value) VALUES (${sqlString(day)}, 'kv_writes', 1)`,
    'ON CONFLICT (day, name) DO UPDATE SET value = value + 1',
  ].join('\n')
}

function auditInsert({ profile, resume, now }: ProfileImport): string {
  const highlights = profile.applicant.highlights.length
  const summary =
    resume === null
      ? `Outreach profile imported from leadsgen.toml (${highlights} highlights)`
      : `Outreach profile imported from leadsgen.toml (${highlights} highlights, resume ${resume.filename})`
  const detail = JSON.stringify({ source: 'import-profile', highlights, resume: resume !== null })
  return [
    'INSERT INTO audit_log (at, actor_type, action, subject_type, subject_id, summary, detail_json)',
    `VALUES (${sqlInteger(now)}, 'system', 'settings.profile_updated', 'profile', '1', ${sqlText(summary)},`,
    `  ${sqlString(detail)})`,
  ].join('\n')
}

export function profileImportStatements(input: ProfileImport): string[] {
  if (input.resume === null) return [profileUpdate(input), auditInsert(input)]
  return [
    resumeInsert(input.resume, input.now),
    profileUpdate(input),
    kvWriteCount(input.day),
    auditInsert(input),
  ]
}
