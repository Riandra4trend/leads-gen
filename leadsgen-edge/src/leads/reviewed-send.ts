import type { SessionUser } from '../contracts/http'
import type { SendOutcome } from '../contracts/mail'
import type { Deps } from '../deps'
import type { Budget } from '../lib/budget'
import { isEmailAddress } from '../lib/email-address'
import { legacy } from '../lib/errors'
import { utcDay } from '../lib/time'
import { profileRowStatement, snapshotOf, type ProfileRow } from './profile-repo'
import {
  contentLengthProblem,
  DAILY_LIMIT_REACHED,
  ensureCanSend,
  mailerUnconfiguredError,
} from './send-guards'
import { APPLICATIONS_COUNT_APPLIED_TODAY_SQL } from './tracker-repo'
import { isBlank, rustTrim } from './text'
import type { EmailPreview, HuntOutcome, Startup } from './types'

export type ReviewedSendInput = { startup: Startup; email: EmailPreview }

function unconfirmedDetail(detail: string): string {
  return (
    `mailer error: Resend did not confirm the send (${detail}); it may still be delivered, ` +
    'check Mail > Sent before retrying'
  )
}

function outcomeOf(result: SendOutcome): HuntOutcome {
  switch (result.state) {
    case 'sent':
      return { kind: 'applied' }
    case 'failed':
      return { kind: 'send_failed', detail: `mailer error: ${result.detail}` }
    case 'queued':
      return { kind: 'send_failed', detail: unconfirmedDetail(result.detail) }
    case 'cap_reached':
      throw legacy.invalidInput(DAILY_LIMIT_REACHED)
  }
}

// POST /api/startups/send: Rust's checks in Rust order, the edge guards (+) in between (6.1.4).
// APPLIED is written by the outreach kind hook in the pipeline's finalize batch, not here.
export async function reviewedSend(
  deps: Deps,
  budget: Budget,
  user: SessionUser,
  input: ReviewedSendInput,
  now: number,
): Promise<{ outcome: HuntOutcome }> {
  if (!deps.config.mailerConfigured) throw mailerUnconfiguredError(deps)
  const { startup, email } = input
  const day = utcDay(now)
  const db = deps.db
  const [profileResult, existingResult, countResult] = await db.batch([
    profileRowStatement(db),
    db.prepare('SELECT status FROM applications WHERE yc_slug = ?1').bind(startup.slug),
    db.prepare(APPLICATIONS_COUNT_APPLIED_TODAY_SQL).bind(day),
  ])
  const profile = snapshotOf(profileResult.results[0] as ProfileRow)
  ensureCanSend(deps, profile)

  const recipient = rustTrim(email.to)
  if (!isEmailAddress(recipient)) {
    throw legacy.invalidInput(`\`${recipient}\` is not a valid recipient address`)
  }
  if (isBlank(email.subject) || isBlank(email.body)) {
    throw legacy.invalidInput('subject and body must not be empty')
  }
  const tooLong = contentLengthProblem(email.subject, email.body)
  if (tooLong !== null) throw legacy.invalidInput(tooLong)
  const resume = profile.resume
  if (resume === null) throw legacy.invalidInput('a resume attachment is required to send')
  const existing = existingResult.results[0] as { status: string } | undefined
  if (existing?.status === 'APPLIED') {
    throw legacy.invalidInput(`${startup.name} was already applied to`)
  }
  if ((await deps.pipeline.suppressedAmong([recipient])).length > 0) {
    throw legacy.invalidInput(`${recipient} is on the suppression list`)
  }
  const appliedToday = (countResult.results[0] as { n: number } | undefined)?.n ?? 0
  if (appliedToday >= profile.dailyLimit) throw legacy.invalidInput(DAILY_LIMIT_REACHED)

  const created = await deps.pipeline.createClaimedOutreach(
    {
      messageId: deps.ids.newId('msg'),
      kind: 'outreach',
      ycSlug: startup.slug,
      companyName: startup.name,
      website: startup.website,
      fromAddress: profile.senderAddress,
      fromName: profile.senderName,
      to: recipient,
      replyTo: rustTrim(profile.applicant.email) === '' ? null : profile.applicant.email,
      subject: email.subject,
      body: email.body,
      resumeAttachmentId: resume.attachmentId,
      huntRunId: null,
      createdBy: user.id,
    },
    now,
  )
  if (!created.ok) {
    if (created.reason === 'in_progress') {
      throw legacy.invalidInput(
        `a send to ${startup.name} is already in progress; check Mail > Sent before retrying`,
      )
    }
    throw legacy.invalidInput(DAILY_LIMIT_REACHED)
  }
  const result = await deps.pipeline.dispatchClaimed(created.messageId, created.leaseToken, budget)
  return { outcome: outcomeOf(result) }
}
