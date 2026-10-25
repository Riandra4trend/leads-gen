import { apiError } from '../lib/errors'
import { DAY_MS, msFromIsoWithOffset, SECOND_MS } from '../lib/time'
import {
  cleanDisplayName,
  FROM_NAME_MAX,
  MAX_RECIPIENTS,
  normalizeRecipientLists,
  parseReplyTo,
  senderProblem,
  type FieldErrors,
} from './addresses'
import { MAX_ATTACHMENTS } from './schemas'
import { parseStringList } from './stored-json'

export const NOW_TOLERANCE_MS = 30 * SECOND_MS
export const MAX_SCHEDULE_AHEAD_MS = 90 * DAY_MS
export const ATTACHMENTS_TOTAL_MAX_BYTES = 10 * 1024 * 1024
export const SUBJECT_MAX = 998
export const BODY_MAX = 200_000

export type StoredDraft = {
  from_address: string
  from_name: string | null
  reply_to: string | null
  to_json: string
  cc_json: string
  bcc_json: string
  subject: string
  body_text: string
}

// What a message carries once it leaves draft: bare, lowercase, deduplicated recipients (7.2).
export type SendContent = {
  fromAddress: string
  fromName: string | null
  replyTo: string | null
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  recipients: string[]
}

function validationFailed(errors: FieldErrors): never {
  const [field, message] = Object.entries(errors)[0]
  throw apiError('validation_failed', `${field}: ${message}`, { fields: errors })
}

export function validateForSend(
  draft: StoredDraft,
  attachmentSizes: readonly number[],
  senderDomains: readonly string[],
): SendContent {
  const errors: FieldErrors = {}
  const senderIssue = senderProblem(draft.from_address, senderDomains)
  if (senderIssue !== null) errors.from_address = senderIssue
  const fromName = cleanDisplayName(draft.from_name)
  if (fromName !== null && fromName.length > FROM_NAME_MAX) {
    errors.from_name = `must be at most ${FROM_NAME_MAX} characters`
  }

  const { lists, errors: recipientErrors } = normalizeRecipientLists({
    to: parseStringList(draft.to_json),
    cc: parseStringList(draft.cc_json),
    bcc: parseStringList(draft.bcc_json),
  })
  Object.assign(errors, recipientErrors)
  const recipients = [...lists.to, ...lists.cc, ...lists.bcc]
  const toHasErrors = Object.keys(recipientErrors).some((field) => field.startsWith('to.'))
  if (lists.to.length === 0 && !toHasErrors) errors.to = 'add at least one recipient'
  else if (recipients.length > MAX_RECIPIENTS) {
    errors.to = `at most ${MAX_RECIPIENTS} recipients in total; use a campaign for larger lists`
  }

  const subject = draft.subject.replace(/[\r\n]+/g, ' ').trim()
  if (subject === '') errors.subject = 'must not be empty'
  else if (subject.length > SUBJECT_MAX)
    errors.subject = `must be at most ${SUBJECT_MAX} characters`
  if (draft.body_text.trim() === '') errors.body_text = 'must not be empty'
  else if (draft.body_text.length > BODY_MAX) {
    errors.body_text = `must be at most ${BODY_MAX} characters`
  }

  const replyTo = parseReplyTo(draft.reply_to)
  if (!replyTo.valid) errors.reply_to = 'must be a valid email address'

  const totalBytes = attachmentSizes.reduce((sum, size) => sum + size, 0)
  if (attachmentSizes.length > MAX_ATTACHMENTS) {
    errors.attachment_ids = `at most ${MAX_ATTACHMENTS} attachments`
  } else if (totalBytes > ATTACHMENTS_TOTAL_MAX_BYTES) {
    errors.attachment_ids = 'attachments may total at most 10 MiB'
  }

  if (Object.keys(errors).length > 0) validationFailed(errors)
  return {
    fromAddress: draft.from_address,
    fromName,
    replyTo: replyTo.address,
    to: lists.to,
    cc: lists.cc,
    bcc: lists.bcc,
    subject,
    recipients,
  }
}

// 6.0.4: null means "now"; a time within 30 s of now counts as now.
export function resolveFutureTime(
  input: string | null | undefined,
  now: number,
  field: string,
): number | null {
  if (input === null || input === undefined) return null
  let at: number
  try {
    at = msFromIsoWithOffset(input)
  } catch {
    validationFailed({ [field]: 'must be an ISO 8601 time with Z or an offset' })
  }
  if (at < now - NOW_TOLERANCE_MS) validationFailed({ [field]: 'must not be in the past' })
  if (at > now + MAX_SCHEDULE_AHEAD_MS) validationFailed({ [field]: 'must be within 90 days' })
  return at <= now + NOW_TOLERANCE_MS ? null : at
}

export function resolveScheduledAt(input: string | null | undefined, now: number): number | null {
  return resolveFutureTime(input, now, 'scheduled_at')
}
