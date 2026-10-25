import type { BaseDeps } from '../deps'
import { legacy } from '../lib/errors'
import type { ProfileSnapshot } from './ports'

export const SENDER_NOT_SET = 'outreach sender is not set; choose one in Settings > Profile'
export const DAILY_LIMIT_REACHED = 'daily send limit reached, try again tomorrow'
export const SUBJECT_MAX = 998
export const BODY_MAX = 200_000

export function mailerUnconfiguredError(deps: Pick<BaseDeps, 'mailer'>) {
  return legacy.plain(
    400,
    `${deps.mailer.providerName} is not configured; check the [email] section and API token`,
  )
}

// Rust `ensure_can_send` (mailer, then resume) plus the edge's outreach-sender check (D9).
export function ensureCanSend(deps: Pick<BaseDeps, 'config' | 'mailer'>, profile: ProfileSnapshot) {
  if (!deps.config.mailerConfigured) throw mailerUnconfiguredError(deps)
  if (profile.resume === null) {
    throw legacy.plain(400, 'resume file not found; fix [applicant].resume_path')
  }
  if (profile.senderAddress === '') throw legacy.plain(400, SENDER_NOT_SET)
}

// The messages table's own limits (checked on the UTF-16 length, which is never below SQLite's
// character count): past them the outreach insert would fail its CHECK constraint.
export function contentLengthProblem(subject: string, body: string): string | null {
  if (subject.length > SUBJECT_MAX) return `subject must be at most ${SUBJECT_MAX} characters`
  if (body.length > BODY_MAX) return `body must be at most ${BODY_MAX} characters`
  return null
}
