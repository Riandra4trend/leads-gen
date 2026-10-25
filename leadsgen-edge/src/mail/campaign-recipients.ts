import type {
  TCampaignRecipient,
  TDeliveryStatus,
  TRecipientStatus,
  TRecipientUploadResult,
} from '../contracts/api'
import type { AppContext } from '../contracts/http'
import { AUDIT_COLUMNS, AUDIT_SUMMARY_MAX, auditRow } from '../lib/audit'
import { normalizeAddress, parseAddress } from '../lib/email-address'
import { apiError } from '../lib/errors'
import { pageMeta, pageRequest, type Paginated } from '../lib/pagination'
import { isoFromMs } from '../lib/time'
import { actorOf, requireUser } from '../security/gate'
import { displayName, likePattern, notFound } from './api-helpers'
import { quoted } from './audit'
import {
  CAMPAIGN_RECIPIENTS_MAX,
  RECIPIENT_VARIABLES_MAX,
  type RecipientInput,
} from './campaign-schemas'
import { invalidState } from './drafts'
import { parseStringRecord } from './stored-json'
import { SUPPRESSED_AMONG_SQL } from './suppressions'

const VARIABLE_KEY = /^[a-z][a-z0-9_]{0,63}$/
const VARIABLE_VALUE_MAX = 1000
const VARIABLES_JSON_MAX = 8192
const NAME_MAX = 200
const EMAIL_MAX = 254
const INVALID_LISTED_MAX = 50
const INSERT_CHUNK = 100

const CAMPAIGN_STATE_SQL = 'SELECT name, status, recipients_total FROM campaigns WHERE id = ?1'

// The summaries count rows in SQL, so they stay exact when a concurrent upload stores an address or
// takes the remaining room first. ?5 and ?6 surround the count.
const RECIPIENTS_UPLOADED_AUDIT_SQL = `INSERT INTO audit_log (${AUDIT_COLUMNS})
SELECT ?1, ?2, ?3, ?4, 'campaign.recipients_uploaded', 'campaign', ?7,
  substr(?5 || stored.n || CASE stored.n WHEN 1 THEN ' recipient' ELSE ' recipients' END || ?6
    || CASE WHEN stored.suppressed > 0 THEN ' (' || stored.suppressed || ' suppressed)' ELSE '' END,
    1, ${AUDIT_SUMMARY_MAX}),
  json_object('mode', ?8, 'stored', stored.n, 'suppressed', stored.suppressed), ?9, ?10
FROM (SELECT COUNT(*) AS n, COALESCE(SUM(status = 'skipped'), 0) AS suppressed
      FROM campaign_recipients WHERE id IN (SELECT value FROM json_each(?11))) AS stored
WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ?7 AND status = 'draft')
  AND (stored.n > 0 OR ?8 = 'replace')`

// Placed before the delete it describes; nothing is written when there was nothing to remove.
const RECIPIENTS_CLEARED_AUDIT_SQL = `INSERT INTO audit_log (${AUDIT_COLUMNS})
SELECT ?1, ?2, ?3, ?4, 'campaign.recipients_cleared', 'campaign', c.id,
  substr(?5 || removed.n || CASE removed.n WHEN 1 THEN ' recipient' ELSE ' recipients' END
    || ' from the campaign "' || c.name || '"', 1, ${AUDIT_SUMMARY_MAX}),
  json_object('removed', removed.n), ?6, ?7
FROM campaigns c, (SELECT COUNT(*) AS n FROM campaign_recipients WHERE campaign_id = ?8) AS removed
WHERE c.id = ?8 AND c.status = 'draft' AND removed.n > 0`

const EXISTING_EMAILS_SQL = `SELECT email FROM campaign_recipients
WHERE campaign_id = ?1 AND email IN (SELECT value FROM json_each(?2))`

const DELETE_RECIPIENTS_SQL = `DELETE FROM campaign_recipients
WHERE campaign_id = ?1 AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'draft')`

// Positions continue after the current maximum; ON CONFLICT drops an address a concurrent upload stored
// first, and the size check keeps the campaign within its 500 recipients.
const INSERT_RECIPIENTS_SQL = `INSERT INTO campaign_recipients (id, campaign_id, position, email, name, variables_json, status,
  skip_reason, created_at, updated_at)
SELECT json_extract(r.value, '$.id'), ?1,
  (SELECT COALESCE(MAX(position), -1) FROM campaign_recipients WHERE campaign_id = ?1) + 1 + r.key,
  json_extract(r.value, '$.email'), json_extract(r.value, '$.name'), json_extract(r.value, '$.variables_json'),
  json_extract(r.value, '$.status'), json_extract(r.value, '$.skip_reason'), ?3, ?3
FROM json_each(?2) r
WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'draft')
  AND (SELECT COUNT(*) FROM campaign_recipients WHERE campaign_id = ?1) + json_array_length(?2) <= ${CAMPAIGN_RECIPIENTS_MAX}
ON CONFLICT DO NOTHING`

const UPDATE_TOTAL_SQL = `UPDATE campaigns
SET recipients_total = (SELECT COUNT(*) FROM campaign_recipients WHERE campaign_id = ?1),
    version = version + 1, updated_at = ?2
WHERE id = ?1 AND status = 'draft'
RETURNING recipients_total`

const INSERTED_STATUS_SQL = `SELECT status, COUNT(*) AS n FROM campaign_recipients
WHERE id IN (SELECT value FROM json_each(?1))
GROUP BY status`

const CLEAR_TOTAL_SQL = `UPDATE campaigns SET recipients_total = 0, version = version + 1, updated_at = ?2
WHERE id = ?1 AND status = 'draft'`

const RECIPIENT_COLUMNS = `r.id, r.position, r.email, r.name, r.variables_json, r.status, r.skip_reason,
  r.message_id, m.delivery_status, COALESCE(r.last_error, m.last_error) AS last_error, r.updated_at`

type NormalizedRecipient = { email: string; name: string | null; variablesJson: string }
type Invalid = TRecipientUploadResult['invalid'][number]

type RecipientRow = {
  id: string
  position: number
  email: string
  name: string | null
  variables_json: string
  status: TRecipientStatus
  skip_reason: TCampaignRecipient['skip_reason']
  message_id: string | null
  delivery_status: TDeliveryStatus | null
  last_error: string | null
  updated_at: number
}

// 6.2.11: keys become lower_snake_case and must start with a letter, so they work as {{placeholders}}.
export function normalizeVariableKey(raw: string): string | null {
  const key = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '')
  return VARIABLE_KEY.test(key) ? key : null
}

function cleanName(input: string | null | undefined): string | null {
  // eslint-disable-next-line no-control-regex
  const name = (input ?? '').replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim()
  return name === '' ? null : name
}

export function normalizeRecipient(raw: RecipientInput): NormalizedRecipient | { reason: string } {
  const parsed = parseAddress(raw.email)
  if (parsed === null) return { reason: 'not a valid email address' }
  const email = normalizeAddress(parsed.address)
  if (email.length > EMAIL_MAX)
    return { reason: `the address is longer than ${EMAIL_MAX} characters` }
  const name = cleanName(raw.name ?? parsed.name)
  if (name !== null && name.length > NAME_MAX) {
    return { reason: `the name is longer than ${NAME_MAX} characters` }
  }
  const entries = Object.entries(raw.variables ?? {})
  if (entries.length > RECIPIENT_VARIABLES_MAX) {
    return { reason: `at most ${RECIPIENT_VARIABLES_MAX} variables per recipient` }
  }
  const variables: Record<string, string> = {}
  for (const [rawKey, value] of entries) {
    const key = normalizeVariableKey(rawKey)
    if (key === null) return { reason: `"${rawKey.slice(0, 64)}" is not a usable variable name` }
    if (value.length > VARIABLE_VALUE_MAX) {
      return { reason: `the value of ${key} is longer than ${VARIABLE_VALUE_MAX} characters` }
    }
    variables[key] = value
  }
  const variablesJson = JSON.stringify(variables)
  if (variablesJson.length > VARIABLES_JSON_MAX) {
    return { reason: 'the variables take more than 8 KiB' }
  }
  return { email, name, variablesJson }
}

function chunks<T>(items: readonly T[], size: number): T[][] {
  const result: T[][] = []
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size))
  return result
}

async function explainNotDraft(db: D1Database, campaignId: string): Promise<never> {
  const row = await db.prepare(CAMPAIGN_STATE_SQL).bind(campaignId).first<{ status: string }>()
  if (row === null) notFound('campaign')
  invalidState(row.status, 'recipients can only change while the campaign is a draft')
}

// POST /api/mail/campaigns/:id/recipients (6.2.11).
export async function uploadRecipients(
  c: AppContext,
  campaignId: string,
  input: { mode: 'append' | 'replace'; recipients: RecipientInput[] },
): Promise<TRecipientUploadResult> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db, ids } = deps
  const now = deps.clock.now()
  const invalid: Invalid[] = []
  const seen = new Set<string>()
  let duplicates = 0
  const candidates: (NormalizedRecipient & { id: string })[] = []
  input.recipients.forEach((raw, index) => {
    const result = normalizeRecipient(raw)
    if ('reason' in result) {
      if (invalid.length < INVALID_LISTED_MAX) {
        invalid.push({ index, email: raw.email.slice(0, EMAIL_MAX), reason: result.reason })
      }
      return
    }
    if (seen.has(result.email)) {
      duplicates += 1
      return
    }
    seen.add(result.email)
    candidates.push({ ...result, id: ids.newId('rcp') })
  })

  const emails = candidates.map((candidate) => candidate.email)
  const domains = [...new Set(emails.map((email) => email.slice(email.indexOf('@'))))]
  const [campaigns, existing, suppressed] = await db.batch([
    db.prepare(CAMPAIGN_STATE_SQL).bind(campaignId),
    db.prepare(EXISTING_EMAILS_SQL).bind(campaignId, JSON.stringify(emails)),
    db.prepare(SUPPRESSED_AMONG_SQL).bind(JSON.stringify(emails), JSON.stringify(domains)),
  ])
  const campaign = campaigns.results[0] as
    { name: string; status: string; recipients_total: number } | undefined
  if (campaign === undefined) notFound('campaign')
  if (campaign.status !== 'draft') {
    invalidState(campaign.status, 'recipients can only change while the campaign is a draft')
  }
  const stored =
    input.mode === 'replace'
      ? new Set<string>()
      : new Set((existing.results as { email: string }[]).map((row) => row.email))
  const hits = new Set((suppressed.results as { address: string }[]).map((row) => row.address))
  const rows = candidates.filter((candidate) => {
    if (!stored.has(candidate.email)) return true
    duplicates += 1
    return false
  })
  const base = input.mode === 'replace' ? 0 : campaign.recipients_total
  if (base + rows.length > CAMPAIGN_RECIPIENTS_MAX) {
    const room = Math.max(0, CAMPAIGN_RECIPIENTS_MAX - base)
    throw apiError(
      'validation_failed',
      `a campaign holds at most ${CAMPAIGN_RECIPIENTS_MAX} recipients; ${room} more fit`,
      { fields: { recipients: `at most ${room} more recipients fit` }, room },
    )
  }
  if (input.mode === 'append' && rows.length === 0) {
    return { inserted: 0, duplicates, suppressed: 0, invalid, total: campaign.recipients_total }
  }

  const payload = rows.map((row) => {
    const isSuppressed = hits.has(row.email) || hits.has(row.email.slice(row.email.indexOf('@')))
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      variables_json: row.variablesJson,
      status: isSuppressed ? 'skipped' : 'pending',
      skip_reason: isSuppressed ? 'suppressed' : null,
    }
  })
  const statements: D1PreparedStatement[] = []
  if (input.mode === 'replace') statements.push(db.prepare(DELETE_RECIPIENTS_SQL).bind(campaignId))
  for (const chunk of chunks(payload, INSERT_CHUNK)) {
    statements.push(db.prepare(INSERT_RECIPIENTS_SQL).bind(campaignId, JSON.stringify(chunk), now))
  }
  const who = displayName(user)
  const [before, after] =
    input.mode === 'replace'
      ? [`${who} replaced the recipients of the campaign ${quoted(campaign.name)} with `, '']
      : [`${who} added `, ` to the campaign ${quoted(campaign.name)}`]
  const author = auditRow({
    at: now,
    actor: actorOf(c),
    action: 'campaign.recipients_uploaded',
    summary: '',
    ip: c.var.clientIp,
    requestId: c.var.requestId,
  })
  statements.push(
    db
      .prepare(RECIPIENTS_UPLOADED_AUDIT_SQL)
      .bind(
        author.at,
        author.actorType,
        author.actorUserId,
        author.actorEmail,
        before,
        after,
        campaignId,
        input.mode,
        author.ip,
        author.requestId,
        JSON.stringify(payload.map((row) => row.id)),
      ),
    db.prepare(UPDATE_TOTAL_SQL).bind(campaignId, now),
  )
  statements.push(
    db.prepare(INSERTED_STATUS_SQL).bind(JSON.stringify(payload.map((row) => row.id))),
  )
  const results = await db.batch(statements)
  const totals = results[results.length - 2]
  if ((totals.meta.changes ?? 0) === 0) await explainNotDraft(db, campaignId)
  const byStatus = new Map(
    (results[results.length - 1].results as { status: string; n: number }[]).map((row) => [
      row.status,
      row.n,
    ]),
  )
  const inserted = byStatus.get('pending') ?? 0
  const suppressedCount = byStatus.get('skipped') ?? 0
  return {
    inserted,
    // A row a concurrent upload stored first lands nowhere, so it counts as a duplicate.
    duplicates: duplicates + (payload.length - inserted - suppressedCount),
    suppressed: suppressedCount,
    invalid,
    total: (totals.results[0] as { recipients_total: number } | undefined)?.recipients_total ?? 0,
  }
}

export async function clearRecipients(c: AppContext, campaignId: string): Promise<void> {
  const user = requireUser(c)
  const { deps } = c.var
  const { db } = deps
  const now = deps.clock.now()
  const author = auditRow({
    at: now,
    actor: actorOf(c),
    action: 'campaign.recipients_cleared',
    summary: '',
    ip: c.var.clientIp,
    requestId: c.var.requestId,
  })
  const [, , cleared] = await db.batch([
    db
      .prepare(RECIPIENTS_CLEARED_AUDIT_SQL)
      .bind(
        author.at,
        author.actorType,
        author.actorUserId,
        author.actorEmail,
        `${displayName(user)} removed `,
        author.ip,
        author.requestId,
        campaignId,
      ),
    db.prepare(DELETE_RECIPIENTS_SQL).bind(campaignId),
    db.prepare(CLEAR_TOTAL_SQL).bind(campaignId, now),
  ])
  if ((cleared.meta.changes ?? 0) === 0) await explainNotDraft(db, campaignId)
}

function toRecipient(row: RecipientRow): TCampaignRecipient {
  return {
    id: row.id,
    position: row.position,
    email: row.email,
    name: row.name,
    variables: parseStringRecord(row.variables_json),
    status: row.status,
    skip_reason: row.skip_reason,
    message_id: row.message_id,
    delivery_status: row.delivery_status,
    last_error: row.last_error,
    updated_at: isoFromMs(row.updated_at),
  }
}

export async function listRecipients(
  db: D1Database,
  campaignId: string,
  query: { status?: TRecipientStatus; q?: string; page?: number; per_page?: number },
): Promise<Paginated<TCampaignRecipient>> {
  const request = pageRequest(query.page, query.per_page)
  const conditions = ['r.campaign_id = ?']
  const params: (string | number)[] = [campaignId]
  if (query.status !== undefined) {
    conditions.push('r.status = ?')
    params.push(query.status)
  }
  const pattern = likePattern(query.q)
  if (pattern !== null) {
    conditions.push("(r.email LIKE ? ESCAPE '\\' OR r.name LIKE ? ESCAPE '\\')")
    params.push(pattern, pattern)
  }
  const where = `WHERE ${conditions.join(' AND ')}`
  const [campaign, total, page] = await db.batch([
    db.prepare('SELECT 1 AS found FROM campaigns WHERE id = ?1').bind(campaignId),
    db.prepare(`SELECT COUNT(*) AS total FROM campaign_recipients r ${where}`).bind(...params),
    db
      .prepare(
        `SELECT ${RECIPIENT_COLUMNS} FROM campaign_recipients r LEFT JOIN messages m ON m.id = r.message_id
         ${where} ORDER BY r.position LIMIT ? OFFSET ?`,
      )
      .bind(...params, request.perPage, request.offset),
  ])
  if (campaign.results.length === 0) notFound('campaign')
  return {
    data: (page.results as RecipientRow[]).map(toRecipient),
    pagination: pageMeta(request, (total.results[0] as { total: number } | undefined)?.total ?? 0),
  }
}
