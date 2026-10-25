import type { TCampaign } from '../contracts/api'
import type { AppContext } from '../contracts/http'
import type { Deps } from '../deps'
import { auditStatement, guardedAuditStatement } from '../lib/audit'
import { apiError } from '../lib/errors'
import { isoFromMs } from '../lib/time'
import { actorOf, requireUser } from '../security/gate'
import {
  cleanDisplayName,
  FROM_NAME_MAX,
  parseReplyTo,
  senderProblem,
  type FieldErrors,
} from './addresses'
import { displayName, notFound } from './api-helpers'
import { quoted } from './audit'
import type { CampaignCreateInput, CampaignUpdateInput } from './campaign-schemas'
import { CAMPAIGN_ATTACHMENTS_MAX, RECIPIENT_VARIABLES_MAX } from './campaign-schemas'
import {
  CAMPAIGN_CANCEL_CAMPAIGN_SQL,
  CAMPAIGN_CANCEL_MESSAGES_SQL,
  CAMPAIGN_CANCEL_PENDING_SQL,
  CAMPAIGN_CANCEL_QUEUED_SQL,
  CAMPAIGN_LAUNCH_SQL,
  CAMPAIGN_MISSING_COUNT_SQL,
  CAMPAIGN_PAUSE_SQL,
  CAMPAIGN_RESUME_GUARDED_SQL,
  CAMPAIGN_SKIP_MISSING_GUARDED_SQL,
  loadCampaign,
  loadCampaignRow,
  SELECT_CAMPAIGN,
  templateOf,
  type CampaignRow,
} from './campaigns-repo'
import { invalidState } from './drafts'
import { SENDABLE_ATTACHMENTS_SQL } from './messages-repo'
import { customVariablesOf, type CampaignTemplate } from './render'
import { ATTACHMENTS_TOTAL_MAX_BYTES, resolveFutureTime } from './send-validation'

type CampaignColumns = Partial<{
  name: string
  from_address: string
  from_name: string | null
  reply_to: string | null
  subject_template: string
  body_template: string
  include_opt_out: number
  opt_out_text: string
  throttle_per_minute: number
}>

const LINK_ATTACHMENTS_SQL = `INSERT INTO campaign_attachments (campaign_id, attachment_id, position)
SELECT ?1, value, key FROM json_each(?2)
WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ?1)`

// Link changes run before the guarded update and repeat its precondition, so a stale write changes nothing.
const UNLINK_DRAFT_ATTACHMENTS_SQL = `DELETE FROM campaign_attachments
WHERE campaign_id = ?1 AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'draft' AND version = ?2)`

const LINK_DRAFT_ATTACHMENTS_SQL = `INSERT INTO campaign_attachments (campaign_id, attachment_id, position)
SELECT ?1, value, key FROM json_each(?2)
WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'draft' AND version = ?3)`

const LAUNCH_FACTS_SQL = `SELECT
  (SELECT COUNT(*) FROM campaign_recipients WHERE campaign_id = ?1 AND status = 'pending') AS pending,
  (SELECT COUNT(*) FROM campaign_attachments WHERE campaign_id = ?1) AS attachments,
  (SELECT COALESCE(SUM(a.size_bytes), 0) FROM campaign_attachments ca JOIN attachments a ON a.id = ca.attachment_id
   WHERE ca.campaign_id = ?1) AS attachment_bytes`

const CAMPAIGN_STATE_SQL = 'SELECT status, version, recipients_total FROM campaigns WHERE id = ?1'

const DRAFT_GUARD =
  "EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND status = 'draft' AND version = ?)"

// Pending recipients that lack at least one of the variables (a JSON array): two parameters however
// many variables the templates use.
const MISSING_ANY_SQL = `SELECT COUNT(*) AS missing FROM campaign_recipients r
WHERE r.campaign_id = ?1 AND r.status = 'pending'
  AND EXISTS (SELECT 1 FROM json_each(?2) v
              WHERE trim(COALESCE(json_extract(r.variables_json, '$.' || v.value), '')) = '')`

type LaunchFacts = { pending: number; attachments: number; attachment_bytes: number }
type StateRow = { status: string; version: number; recipients_total: number }

function validationFailed(errors: FieldErrors): never {
  const [field, message] = Object.entries(errors)[0]
  throw apiError('validation_failed', `${field}: ${message}`, { fields: errors })
}

function versionConflict(currentVersion: number): never {
  throw apiError('version_conflict', 'this campaign changed; reload it and try again', {
    current_version: currentVersion,
  })
}

// The variables the recipients must supply. A recipient carries at most 30, so templates that need
// more can never be filled; refusing them also keeps the per-variable count statements bounded.
export function usableVariables(template: CampaignTemplate): string[] {
  const used = customVariablesOf(template)
  if (used.length > RECIPIENT_VARIABLES_MAX) {
    validationFailed({
      body_template: `uses ${used.length} template variables; a recipient carries at most ${RECIPIENT_VARIABLES_MAX}`,
    })
  }
  return used
}

// Draft content is lenient (the launch checks sender and text) but always fits the column CHECKs.
function campaignColumns(input: Omit<CampaignUpdateInput, 'version'>): CampaignColumns {
  const columns: CampaignColumns = {}
  const errors: FieldErrors = {}
  if (input.name !== undefined) columns.name = input.name
  if (input.from_address !== undefined) {
    columns.from_address = input.from_address.trim().toLowerCase()
  }
  if (input.from_name !== undefined) {
    const name = cleanDisplayName(input.from_name)
    if (name !== null && name.length > FROM_NAME_MAX) {
      errors.from_name = `must be at most ${FROM_NAME_MAX} characters`
    } else columns.from_name = name
  }
  if (input.reply_to !== undefined) {
    const replyTo = parseReplyTo(input.reply_to)
    if (replyTo.valid) columns.reply_to = replyTo.address
    else errors.reply_to = 'must be a valid email address'
  }
  if (input.subject_template !== undefined) columns.subject_template = input.subject_template
  if (input.body_template !== undefined) columns.body_template = input.body_template
  if (input.include_opt_out !== undefined) columns.include_opt_out = input.include_opt_out ? 1 : 0
  if (input.opt_out_text !== undefined) columns.opt_out_text = input.opt_out_text
  if (input.throttle_per_minute !== undefined) {
    columns.throttle_per_minute = input.throttle_per_minute
  }
  if (Object.keys(errors).length > 0) validationFailed(errors)
  return columns
}

// At most 3 existing outbound or resume files, at most 10 MiB decoded together (6.2.11).
async function checkAttachments(db: D1Database, ids: readonly string[]): Promise<string[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return unique
  const { results } = await db
    .prepare(SENDABLE_ATTACHMENTS_SQL)
    .bind(JSON.stringify(unique))
    .run<{ id: string; size_bytes: number }>()
  const sizes = new Map(results.map((row) => [row.id, row.size_bytes]))
  const errors: FieldErrors = {}
  ids.forEach((id, index) => {
    if (!sizes.has(id)) errors[`attachment_ids.${index}`] = 'attachment not found'
  })
  const total = [...sizes.values()].reduce((sum, size) => sum + size, 0)
  if (Object.keys(errors).length === 0 && total > ATTACHMENTS_TOTAL_MAX_BYTES) {
    errors.attachment_ids = 'attachments may total at most 10 MiB'
  }
  if (Object.keys(errors).length > 0) validationFailed(errors)
  return unique
}

async function loaded(deps: Deps, id: string): Promise<TCampaign> {
  const campaign = await loadCampaign(deps, id, deps.clock.now())
  if (campaign === null) notFound('campaign')
  return campaign
}

async function requireCampaign(db: D1Database, id: string): Promise<CampaignRow> {
  const row = await loadCampaignRow(db, id)
  if (row === null) notFound('campaign')
  return row
}

async function explainDraftConflict(
  db: D1Database,
  id: string,
  expectedVersion: number,
): Promise<never> {
  const current = await db.prepare(CAMPAIGN_STATE_SQL).bind(id).first<StateRow>()
  if (current === null) notFound('campaign')
  if (current.status !== 'draft') {
    invalidState(current.status, 'only a draft campaign can be edited or launched')
  }
  if (current.version !== expectedVersion) versionConflict(current.version)
  if (current.recipients_total === 0) validationFailed({ recipients: 'add at least one recipient' })
  invalidState(current.status, 'the campaign changed; reload it')
}

export async function createCampaign(
  c: AppContext,
  input: CampaignCreateInput,
): Promise<TCampaign> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const columns = Object.entries(campaignColumns(input))
  const attachmentIds = await checkAttachments(db, input.attachment_ids ?? [])
  const id = deps.ids.newId('cmp')
  const now = deps.clock.now()
  const names = ['id', 'created_by', 'created_at', 'updated_at', ...columns.map(([name]) => name)]
  const statements = [
    db
      .prepare(
        `INSERT INTO campaigns (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      )
      .bind(id, user.id, now, now, ...columns.map(([, value]) => value)),
  ]
  if (attachmentIds.length > 0) {
    statements.push(db.prepare(LINK_ATTACHMENTS_SQL).bind(id, JSON.stringify(attachmentIds)))
  }
  statements.push(
    auditStatement(db, {
      at: now,
      actor: actorOf(c),
      action: 'campaign.created',
      subjectType: 'campaign',
      subjectId: id,
      summary: `${displayName(user)} created the campaign ${quoted(input.name)}`,
      ip: c.var.clientIp,
      requestId: c.var.requestId,
    }),
  )
  await db.batch(statements)
  return loaded(deps, id)
}

// PUT changes only the fields present; attachment_ids, when present, replaces the whole set.
export async function updateCampaign(
  c: AppContext,
  id: string,
  input: CampaignUpdateInput,
): Promise<TCampaign> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const { version, ...fields } = input
  const columns = Object.entries(campaignColumns(fields))
  const attachmentIds =
    input.attachment_ids === undefined ? null : await checkAttachments(db, input.attachment_ids)
  const row = await requireCampaign(db, id)
  const now = deps.clock.now()
  // The audit runs first and repeats the update's precondition, so it records only an edit that applied.
  const statements: D1PreparedStatement[] = [
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'campaign.updated',
        subjectType: 'campaign',
        subjectId: id,
        summary: `${displayName(user)} updated the campaign ${quoted(fields.name ?? row.name)}`,
        detail: { fields: Object.keys(fields).sort(), version: version + 1 },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      DRAFT_GUARD,
      [id, version],
    ),
  ]
  if (attachmentIds !== null) {
    statements.push(db.prepare(UNLINK_DRAFT_ATTACHMENTS_SQL).bind(id, version))
    if (attachmentIds.length > 0) {
      statements.push(
        db.prepare(LINK_DRAFT_ATTACHMENTS_SQL).bind(id, JSON.stringify(attachmentIds), version),
      )
    }
  }
  const assignments = columns.map(([name]) => `${name} = ?`)
  statements.push(
    db
      .prepare(
        `UPDATE campaigns SET ${[...assignments, 'version = version + 1', 'updated_at = ?'].join(', ')}
         WHERE id = ? AND status = 'draft' AND version = ?`,
      )
      .bind(...columns.map(([, value]) => value), now, id, version),
  )
  const results = await db.batch(statements)
  if ((results[results.length - 1].meta.changes ?? 0) === 0) {
    await explainDraftConflict(db, id, version)
  }
  return loaded(deps, id)
}

export async function deleteCampaign(c: AppContext, id: string): Promise<void> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const row = await requireCampaign(db, id)
  const [, removed] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: deps.clock.now(),
        actor: actorOf(c),
        action: 'campaign.deleted',
        subjectType: 'campaign',
        subjectId: id,
        summary: `${displayName(user)} deleted the draft campaign ${quoted(row.name)}`,
        detail: { recipients: row.recipients_total },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      "EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND status = 'draft')",
      [id],
    ),
    db.prepare("DELETE FROM campaigns WHERE id = ?1 AND status = 'draft'").bind(id),
  ])
  if ((removed.meta.changes ?? 0) > 0) return
  const current = await db.prepare(CAMPAIGN_STATE_SQL).bind(id).first<StateRow>()
  if (current === null) notFound('campaign')
  invalidState(current.status, 'only a draft campaign can be deleted; cancel it instead')
}

function launchProblems(
  row: CampaignRow,
  facts: LaunchFacts,
  senderDomains: readonly string[],
): FieldErrors {
  const errors: FieldErrors = {}
  const sender = senderProblem(row.from_address, senderDomains)
  if (sender !== null) errors.from_address = sender
  if (row.subject_template.replace(/[\r\n]+/g, ' ').trim() === '') {
    errors.subject_template = 'must not be empty'
  }
  if (row.body_template.trim() === '') errors.body_template = 'must not be empty'
  if (facts.pending === 0) errors.recipients = 'add at least one recipient who is not suppressed'
  if (facts.attachments > CAMPAIGN_ATTACHMENTS_MAX) {
    errors.attachment_ids = `at most ${CAMPAIGN_ATTACHMENTS_MAX} attachments`
  } else if (facts.attachment_bytes > ATTACHMENTS_TOTAL_MAX_BYTES) {
    errors.attachment_ids = 'attachments may total at most 10 MiB'
  }
  return errors
}

// Counts per variable for the 422, plus how many pending recipients miss at least one of them.
async function missingCounts(
  db: D1Database,
  id: string,
  used: readonly string[],
): Promise<{ perVariable: Record<string, number>; anyMissing: number }> {
  const results = await db.batch([
    ...used.map((name) => db.prepare(CAMPAIGN_MISSING_COUNT_SQL).bind(id, name)),
    db.prepare(MISSING_ANY_SQL).bind(id, JSON.stringify(used)),
  ])
  const count = (result: D1Result) =>
    (result.results[0] as { missing: number } | undefined)?.missing ?? 0
  const perVariable: Record<string, number> = {}
  used.forEach((name, index) => {
    const missing = count(results[index])
    if (missing > 0) perVariable[name] = missing
  })
  return { perVariable, anyMissing: count(results[results.length - 1]) }
}

// POST /api/mail/campaigns/:id/launch: after this the content is frozen, so the preview is what is sent.
export async function launchCampaign(
  c: AppContext,
  id: string,
  input: { version: number; start_at?: string | null; skip_missing?: boolean },
): Promise<TCampaign> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const now = deps.clock.now()
  const [campaigns, factRows] = await db.batch([
    db.prepare(`${SELECT_CAMPAIGN} WHERE c.id = ?1`).bind(id),
    db.prepare(LAUNCH_FACTS_SQL).bind(id),
  ])
  const row = campaigns.results[0] as CampaignRow | undefined
  if (row === undefined) notFound('campaign')
  if (row.status !== 'draft') invalidState(row.status, 'this campaign was already launched')
  if (row.version !== input.version) versionConflict(row.version)
  const facts = (factRows.results[0] as LaunchFacts | undefined) ?? {
    pending: 0,
    attachments: 0,
    attachment_bytes: 0,
  }
  const problems = launchProblems(row, facts, deps.config.senderDomains)
  if (Object.keys(problems).length > 0) validationFailed(problems)
  const startAt = resolveFutureTime(input.start_at, now, 'start_at') ?? now

  const statements: D1PreparedStatement[] = []
  const used = usableVariables(templateOf(row))
  let skipped = 0
  if (used.length > 0) {
    const missing = await missingCounts(db, id, used)
    if (Object.keys(missing.perVariable).length > 0 && input.skip_missing !== true) {
      throw apiError('missing_variables', 'some recipients have no value for a template variable', {
        variables: missing.perVariable,
      })
    }
    if (missing.anyMissing >= facts.pending) {
      validationFailed({ recipients: 'every pending recipient is missing a template variable' })
    }
    skipped = missing.anyMissing
    if (skipped > 0) {
      statements.push(
        ...used.map((name) =>
          db.prepare(CAMPAIGN_SKIP_MISSING_GUARDED_SQL).bind(id, name, now, input.version),
        ),
      )
    }
  }
  const when = startAt > now ? ` for ${isoFromMs(startAt)}` : ''
  const skippedNote = skipped > 0 ? `, ${skipped} skipped for missing values` : ''
  statements.push(
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'campaign.launched',
        subjectType: 'campaign',
        subjectId: id,
        summary: `${displayName(user)} ${startAt > now ? 'scheduled' : 'launched'} the campaign ${quoted(row.name)}${when} (${facts.pending - skipped} recipients${skippedNote})`,
        detail: { start_at: isoFromMs(startAt), skipped_missing: skipped },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      DRAFT_GUARD,
      [id, input.version],
    ),
    db.prepare(CAMPAIGN_LAUNCH_SQL).bind(id, input.version, startAt, now),
  )
  const results = await db.batch(statements)
  if ((results[results.length - 1].meta.changes ?? 0) === 0) {
    await explainDraftConflict(db, id, input.version)
  }
  return loaded(deps, id)
}

export async function pauseCampaign(c: AppContext, id: string): Promise<TCampaign> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const row = await requireCampaign(db, id)
  if (row.status !== 'running' && row.status !== 'scheduled') {
    invalidState(row.status, 'only a running or scheduled campaign can be paused')
  }
  const now = deps.clock.now()
  const [, paused] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'campaign.paused',
        subjectType: 'campaign',
        subjectId: id,
        summary: `${displayName(user)} paused the campaign ${quoted(row.name)}`,
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      "EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND status IN ('running', 'scheduled'))",
      [id],
    ),
    db.prepare(CAMPAIGN_PAUSE_SQL).bind(id, 'user', now),
  ])
  if ((paused.meta.changes ?? 0) === 0) {
    const current = await requireCampaign(db, id)
    invalidState(current.status, 'only a running or scheduled campaign can be paused')
  }
  return loaded(deps, id)
}

// After an automatic pause (complaint or bounce rate) the user must acknowledge the reason.
export async function resumeCampaign(
  c: AppContext,
  id: string,
  acknowledge: boolean,
): Promise<TCampaign> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const row = await requireCampaign(db, id)
  if (row.status !== 'paused') invalidState(row.status, 'only a paused campaign can be resumed')
  if (row.paused_reason !== 'user' && !acknowledge) {
    throw apiError(
      'invalid_state',
      'this campaign was paused automatically; acknowledge the reason to resume it',
      { status: row.status, reason: 'acknowledge_required', paused_reason: row.paused_reason },
    )
  }
  const now = deps.clock.now()
  const ack = acknowledge ? 1 : 0
  const [, resumed] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'campaign.resumed',
        subjectType: 'campaign',
        subjectId: id,
        summary: `${displayName(user)} resumed the campaign ${quoted(row.name)}`,
        detail: { paused_reason: row.paused_reason, acknowledged: acknowledge },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      "EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND status = 'paused' AND (paused_reason = 'user' OR ? = 1))",
      [id, ack],
    ),
    db.prepare(CAMPAIGN_RESUME_GUARDED_SQL).bind(id, now, ack),
  ])
  if ((resumed.meta.changes ?? 0) === 0) {
    const current = await requireCampaign(db, id)
    invalidState(current.status, 'the campaign changed; reload it')
  }
  return loaded(deps, id)
}

// 7.8: one conditional batch. Every dependent statement checks the cancellation the first one made, so
// a lost race changes nothing; messages already sending finish and report through the campaign hook.
export async function cancelCampaign(c: AppContext, id: string): Promise<TCampaign> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const row = await requireCampaign(db, id)
  if (row.status === 'completed' || row.status === 'canceled') {
    invalidState(row.status, `a ${row.status} campaign cannot be canceled`)
  }
  const now = deps.clock.now()
  // The audit checks campaign_cancel_campaign's precondition just before it, so it records only the
  // cancellation that actually happened.
  const [, canceled] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: now,
        actor: actorOf(c),
        action: 'campaign.canceled',
        subjectType: 'campaign',
        subjectId: id,
        summary: `${displayName(user)} canceled the campaign ${quoted(row.name)}`,
        detail: { previous_status: row.status },
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      },
      "EXISTS (SELECT 1 FROM campaigns WHERE id = ? AND status IN ('draft', 'scheduled', 'running', 'paused'))",
      [id],
    ),
    db.prepare(CAMPAIGN_CANCEL_CAMPAIGN_SQL).bind(id, now),
    db.prepare(CAMPAIGN_CANCEL_PENDING_SQL).bind(id, now),
    db.prepare(CAMPAIGN_CANCEL_MESSAGES_SQL).bind(id, now),
    db.prepare(CAMPAIGN_CANCEL_QUEUED_SQL).bind(id, now),
  ])
  if ((canceled.meta.changes ?? 0) === 0) {
    const current = await requireCampaign(db, id)
    invalidState(current.status, `a ${current.status} campaign cannot be canceled`)
  }
  return loaded(deps, id)
}
