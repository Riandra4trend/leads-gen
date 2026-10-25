import type { TCampaignPreview, TSendResult } from '../contracts/api'
import type { AppContext } from '../contracts/http'
import type { Deps } from '../deps'
import { domainOf, normalizeAddress, parseAddress } from '../lib/email-address'
import { apiError } from '../lib/errors'
import { isoFromMs, nextUtcMidnight, utcDay } from '../lib/time'
import { requireUser } from '../security/gate'
import { senderProblem, type FieldErrors } from './addresses'
import { mailerReady, notFound } from './api-helpers'
import { PREVIEW_LIMIT_DEFAULT } from './campaign-schemas'
import {
  CAMPAIGN_MATERIALIZE_ATTACHMENTS_SQL,
  CAMPAIGN_MISSING_COUNT_SQL,
  CAMPAIGN_PENDING_RECIPIENTS_SQL,
  loadCampaignRow,
  recipientValues,
  SELECT_CAMPAIGN,
  templateOf,
  type CampaignRow,
  type RecipientDataRow,
} from './campaigns-repo'
import { usableVariables } from './campaigns-service'
import { claimInlineStatement, LOAD_PAUSE_SQL } from './claims'
import { DEFAULT_MAX_ATTEMPTS, PRIORITY } from './kinds'
import { loadMessage } from './messages-repo'
import {
  missingVariablesFor,
  renderForRecipient,
  templateVariablesOf,
  testSubject,
  type RecipientValues,
} from './render'
import { CAP_USAGE_SQL, pauseDetail, toDispatch, type CapRow, type PauseRow } from './send-message'
import { suppressedAmong } from './suppressions'
import { composeThreadKey } from './threading'

const RECIPIENTS_BY_ID_SQL = `SELECT id, email, name, variables_json FROM campaign_recipients
WHERE campaign_id = ?1 AND id IN (SELECT value FROM json_each(?2))
ORDER BY position`

// The default test recipient is the first pending one, else the first of any status.
const TEST_RECIPIENT_SQL = `SELECT id, email, name, variables_json FROM campaign_recipients
WHERE campaign_id = ?1
ORDER BY status = 'pending' DESC, position
LIMIT 1`

const RECIPIENT_BY_ID_SQL = `SELECT id, email, name, variables_json FROM campaign_recipients
WHERE campaign_id = ?1 AND id = ?2`

const TEAM_ADDRESS_SQL = 'SELECT 1 AS found FROM users WHERE email = ?1'

const INSERT_TEST_SQL = `INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to, to_json, subject,
  body_text, headers_json, thread_key, campaign_id, next_attempt_at, max_attempts, created_by, created_at, updated_at)
VALUES (?1, 'test', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16)`

const DELETE_TEST_DRAFT_SQL = "DELETE FROM messages WHERE id = ?1 AND status = 'draft'"

// POST /api/mail/campaigns/:id/preview renders exactly what materialization will send.
export async function previewCampaign(
  deps: Deps,
  id: string,
  input: { recipient_ids?: string[]; limit?: number },
): Promise<TCampaignPreview> {
  const { db } = deps
  const row = await loadCampaignRow(db, id)
  if (row === null) notFound('campaign')
  const template = templateOf(row)
  const used = usableVariables(template)
  const selection =
    input.recipient_ids === undefined
      ? db.prepare(CAMPAIGN_PENDING_RECIPIENTS_SQL).bind(id, input.limit ?? PREVIEW_LIMIT_DEFAULT)
      : db.prepare(RECIPIENTS_BY_ID_SQL).bind(id, JSON.stringify(input.recipient_ids))
  const [recipients, ...missing] = await db.batch([
    selection,
    ...used.map((name) => db.prepare(CAMPAIGN_MISSING_COUNT_SQL).bind(id, name)),
  ])
  return {
    data: (recipients.results as RecipientDataRow[]).map((recipient) => {
      const values = recipientValues(recipient)
      const rendered = renderForRecipient(template, values)
      return {
        recipient_id: recipient.id,
        to: recipient.email,
        subject: rendered.subject,
        body_text: rendered.body,
        missing_variables: missingVariablesFor(values, used),
      }
    }),
    summary: {
      template_variables: templateVariablesOf(template),
      missing: Object.fromEntries(
        used.map((name, index) => [
          name,
          (missing[index].results[0] as { missing: number } | undefined)?.missing ?? 0,
        ]),
      ),
    },
  }
}

function validationFailed(errors: FieldErrors): never {
  const [field, message] = Object.entries(errors)[0]
  throw apiError('validation_failed', `${field}: ${message}`, { fields: errors })
}

function dailyCapReached(cap: CapRow, now: number): never {
  throw apiError(
    'daily_cap_reached',
    `no sends left today (${cap.sent_today} of ${cap.daily_cap} used); the cap resets at 00:00 UTC`,
    {
      sent_today: cap.sent_today,
      daily_cap: cap.daily_cap,
      resets_at: isoFromMs(nextUtcMidnight(now)),
    },
  )
}

function testProblems(
  row: CampaignRow,
  to: string,
  isTeamMember: boolean,
  senderDomains: readonly string[],
): FieldErrors {
  const errors: FieldErrors = {}
  const sender = senderProblem(row.from_address, senderDomains)
  if (sender !== null) errors.from_address = sender
  if (row.subject_template.replace(/[\r\n]+/g, ' ').trim() === '') {
    errors.subject_template = 'must not be empty'
  }
  if (row.body_template.trim() === '') errors.body_template = 'must not be empty'
  if (!isTeamMember && !senderDomains.includes(domainOf(to))) {
    errors.to = `a test can only go to a team member or an address on ${senderDomains.join(', ') || 'a sender domain'}`
  }
  return errors
}

// POST /api/mail/campaigns/:id/test (6.2.11, 7.2): a `test` message that goes through the inline send
// path, so it counts toward the cap and never reaches anyone outside the team.
export async function sendCampaignTest(
  c: AppContext,
  id: string,
  input: { to?: string; recipient_id?: string },
): Promise<TSendResult> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const now = deps.clock.now()
  const parsedTo = parseAddress(input.to?.trim() || user.email)
  if (parsedTo === null) validationFailed({ to: 'must be a valid email address' })
  const to = normalizeAddress(parsedTo.address)
  const [campaigns, recipients, team, pauses, caps] = await db.batch([
    db.prepare(`${SELECT_CAMPAIGN} WHERE c.id = ?1`).bind(id),
    input.recipient_id === undefined
      ? db.prepare(TEST_RECIPIENT_SQL).bind(id)
      : db.prepare(RECIPIENT_BY_ID_SQL).bind(id, input.recipient_id),
    db.prepare(TEAM_ADDRESS_SQL).bind(to),
    db.prepare(LOAD_PAUSE_SQL),
    db.prepare(CAP_USAGE_SQL).bind(utcDay(now), deps.config.dailySendCapDefault),
  ])
  const row = campaigns.results[0] as CampaignRow | undefined
  if (row === undefined) notFound('campaign')
  const recipient = recipients.results[0] as RecipientDataRow | undefined
  if (input.recipient_id !== undefined && recipient === undefined) notFound('campaign recipient')
  const problems = testProblems(row, to, team.results.length > 0, deps.config.senderDomains)
  if (Object.keys(problems).length > 0) validationFailed(problems)
  const suppressed = await suppressedAmong(db, [to])
  if (suppressed.length > 0) {
    throw apiError('suppressed_recipient', `${to} is on the suppression list`, {
      addresses: suppressed,
    })
  }
  if (!mailerReady(deps)) {
    throw apiError('not_configured', 'sending is not configured: RESEND_API_KEY is missing')
  }

  // Without any recipient yet, the test renders for the test address itself.
  const values: RecipientValues =
    recipient === undefined ? { email: to, name: null, variables: {} } : recipientValues(recipient)
  const rendered = renderForRecipient(templateOf(row), values)
  const messageId = deps.ids.newId('msg')
  const pause = pauses.results[0] as PauseRow | undefined
  const paused =
    pause !== undefined && pause.mail_paused_until !== null && pause.mail_paused_until > now
  const insert = db
    .prepare(INSERT_TEST_SQL)
    .bind(
      messageId,
      paused ? 'queued' : 'draft',
      PRIORITY.test,
      row.from_address,
      row.from_name,
      row.reply_to,
      JSON.stringify([to]),
      testSubject(rendered.subject),
      rendered.body,
      JSON.stringify(rendered.headers),
      composeThreadKey(messageId),
      id,
      paused ? pause.mail_paused_until : null,
      DEFAULT_MAX_ATTEMPTS.test,
      user.id,
      now,
    )
  const attachments = db.prepare(CAMPAIGN_MATERIALIZE_ATTACHMENTS_SQL).bind(messageId, id)
  const result = async (dispatch: TSendResult['dispatch']): Promise<TSendResult> => {
    const message = await loadMessage(db, messageId)
    if (message === null) notFound('message')
    return { message, dispatch }
  }
  if (paused) {
    await db.batch([insert, attachments])
    return result({ state: 'queued', detail: pauseDetail(pause) })
  }
  const cap = (caps.results[0] as CapRow | undefined) ?? {
    sent_today: 0,
    daily_cap: deps.config.dailySendCapDefault,
  }
  if (cap.daily_cap - cap.sent_today < 1) dailyCapReached(cap, now)

  const leaseToken = deps.ids.newId('lease')
  await db.batch([
    insert,
    attachments,
    claimInlineStatement(db, { id: messageId, version: 1, leaseToken, now }),
  ])
  const outcome = await deps.pipeline.dispatchClaimed(messageId, leaseToken, c.var.budget, {
    revertOnCap: 'draft',
  })
  if (outcome.state === 'cap_reached') {
    const [, latest] = await db.batch([
      db.prepare(DELETE_TEST_DRAFT_SQL).bind(messageId),
      db.prepare(CAP_USAGE_SQL).bind(utcDay(now), deps.config.dailySendCapDefault),
    ])
    dailyCapReached((latest.results[0] as CapRow | undefined) ?? cap, now)
  }
  return result(toDispatch(outcome))
}
