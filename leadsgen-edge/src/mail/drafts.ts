import type { TMessage } from '../contracts/api'
import type { SessionUser } from '../contracts/http'
import type { Deps } from '../deps'
import { apiError } from '../lib/errors'
import { utcDay } from '../lib/time'
import { cleanDisplayName, FROM_NAME_MAX, type FieldErrors } from './addresses'
import { notFound } from './api-helpers'
import { DEFAULT_MAX_ATTEMPTS, PRIORITY } from './kinds'
import {
  DELETE_ATTACHMENT_LINKS_SQL,
  INSERT_ATTACHMENT_LINKS_SQL,
  insertDraftStatements,
  loadMessage,
  SENDABLE_ATTACHMENTS_SQL,
} from './messages-repo'
import type { DraftInput } from './schemas'
import { composeThreadKey } from './threading'

// The fields present in a draft input, normalized only as far as the column CHECKs need.
export type DraftFields = Partial<{
  from_address: string
  from_name: string | null
  reply_to: string | null
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  body_text: string
}>

const LIST_COLUMNS = { to: 'to_json', cc: 'cc_json', bcc: 'bcc_json' } as const

function recipientEntries(list: string[]): string[] {
  return list.map((entry) => entry.trim()).filter((entry) => entry !== '')
}

export function draftFields(input: DraftInput): DraftFields {
  const fields: DraftFields = {}
  if (input.from_address !== undefined)
    fields.from_address = input.from_address.trim().toLowerCase()
  if (input.from_name !== undefined) {
    const name = cleanDisplayName(input.from_name)
    if (name !== null && name.length > FROM_NAME_MAX) {
      const message = `must be at most ${FROM_NAME_MAX} characters`
      throw apiError('validation_failed', `from_name: ${message}`, {
        fields: { from_name: message },
      })
    }
    fields.from_name = name
  }
  if (input.reply_to !== undefined) fields.reply_to = input.reply_to?.trim() || null
  if (input.to !== undefined) fields.to = recipientEntries(input.to)
  if (input.cc !== undefined) fields.cc = recipientEntries(input.cc)
  if (input.bcc !== undefined) fields.bcc = recipientEntries(input.bcc)
  if (input.subject !== undefined) fields.subject = input.subject
  if (input.body_text !== undefined) fields.body_text = input.body_text
  return fields
}

function columnAssignments(fields: DraftFields): [string, string | null][] {
  return Object.entries(fields).map(([field, value]) =>
    Array.isArray(value)
      ? [LIST_COLUMNS[field as keyof typeof LIST_COLUMNS], JSON.stringify(value)]
      : [field, value as string | null],
  )
}

// Attachment links must point at existing outbound or resume rows (the foreign key would refuse
// anything else with a 500).
export async function checkAttachmentIds(db: D1Database, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)]
  if (unique.length === 0) return unique
  const { results } = await db
    .prepare(SENDABLE_ATTACHMENTS_SQL)
    .bind(JSON.stringify(unique))
    .run<{ id: string }>()
  const found = new Set(results.map((row) => row.id))
  const errors: FieldErrors = {}
  ids.forEach((id, index) => {
    if (!found.has(id)) errors[`attachment_ids.${index}`] = 'attachment not found'
  })
  if (Object.keys(errors).length > 0) {
    throw apiError('validation_failed', 'an attachment does not exist', { fields: errors })
  }
  return unique
}

export async function createComposeDraft(
  deps: Deps,
  user: SessionUser,
  input: DraftInput,
): Promise<TMessage> {
  const fields = draftFields(input)
  const attachmentIds = await checkAttachmentIds(deps.db, input.attachment_ids ?? [])
  const id = deps.ids.newId('msg')
  await deps.db.batch(
    insertDraftStatements(deps.db, {
      id,
      kind: 'compose',
      priority: PRIORITY.compose,
      fromAddress: fields.from_address ?? '',
      fromName: fields.from_name ?? null,
      replyTo: fields.reply_to ?? null,
      to: fields.to ?? [],
      cc: fields.cc ?? [],
      bcc: fields.bcc ?? [],
      subject: fields.subject ?? '',
      bodyText: fields.body_text ?? '',
      headers: {},
      threadKey: composeThreadKey(id),
      replyToInboundId: null,
      maxAttempts: DEFAULT_MAX_ATTEMPTS.compose,
      attachmentIds,
      createdBy: user.id,
      now: deps.clock.now(),
    }),
  )
  const message = await loadMessage(deps.db, id)
  if (message === null) notFound('message')
  return message
}

type VersionRow = { status: string; version: number; kind: string; cap_day: string | null }

export async function readVersion(db: D1Database, id: string): Promise<VersionRow | null> {
  return db
    .prepare('SELECT status, version, kind, cap_day FROM messages WHERE id = ?1')
    .bind(id)
    .first<VersionRow>()
}

export function versionConflict(currentVersion: number): never {
  throw apiError('version_conflict', 'this message changed in another tab; reload it', {
    current_version: currentVersion,
  })
}

export function invalidState(status: string, message: string, reason?: string): never {
  throw apiError('invalid_state', message, reason === undefined ? { status } : { status, reason })
}

// Autosave target: only the fields present change, and only on the version the client read.
export async function updateDraft(
  deps: Deps,
  id: string,
  input: DraftInput & { version: number },
): Promise<TMessage> {
  const entries = columnAssignments(draftFields(input))
  const attachmentIds =
    input.attachment_ids === undefined
      ? null
      : await checkAttachmentIds(deps.db, input.attachment_ids)
  const now = deps.clock.now()
  const db = deps.db
  // Link changes run first, guarded by the version the update requires, so a stale autosave
  // can never replace the links of a newer one.
  const statements: D1PreparedStatement[] = []
  if (attachmentIds !== null) {
    statements.push(db.prepare(DELETE_ATTACHMENT_LINKS_SQL).bind(id, input.version))
    if (attachmentIds.length > 0) {
      statements.push(
        db
          .prepare(INSERT_ATTACHMENT_LINKS_SQL)
          .bind(id, JSON.stringify(attachmentIds), input.version),
      )
    }
  }
  statements.push(
    db
      .prepare(
        `UPDATE messages SET ${entries.map(([column]) => `${column} = ?`).join(', ')}${entries.length > 0 ? ', ' : ''}
           version = version + 1, updated_at = ?
         WHERE id = ? AND status = 'draft' AND version = ?`,
      )
      .bind(...entries.map(([, value]) => value), now, id, input.version),
  )
  const results = await db.batch(statements)
  const updated = results[results.length - 1]
  if ((updated.meta.changes ?? 0) === 0) {
    const current = await readVersion(db, id)
    if (current === null) notFound('message')
    if (current.status !== 'draft') invalidState(current.status, 'only drafts can be edited')
    versionConflict(current.version)
  }
  const message = await loadMessage(db, id)
  if (message === null) notFound('message')
  return message
}

export async function duplicateMessage(
  deps: Deps,
  user: SessionUser,
  sourceId: string,
): Promise<TMessage> {
  const id = deps.ids.newId('msg')
  const now = deps.clock.now()
  const [inserted] = await deps.db.batch([
    deps.db
      .prepare(
        `INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to, to_json, cc_json,
           bcc_json, subject, body_text, thread_key, max_attempts, created_by, created_at, updated_at)
         SELECT ?1, 'compose', 'draft', ?2, from_address, from_name, reply_to, to_json, cc_json, bcc_json,
           subject, body_text, ?3, ?4, ?5, ?6, ?6
         FROM messages WHERE id = ?7`,
      )
      .bind(
        id,
        PRIORITY.compose,
        composeThreadKey(id),
        DEFAULT_MAX_ATTEMPTS.compose,
        user.id,
        now,
        sourceId,
      ),
    deps.db
      .prepare(
        `INSERT INTO message_attachments (message_id, attachment_id, position)
         SELECT ?1, attachment_id, position FROM message_attachments
         WHERE message_id = ?2 AND EXISTS (SELECT 1 FROM messages WHERE id = ?1)`,
      )
      .bind(id, sourceId),
  ])
  if ((inserted.meta.changes ?? 0) === 0) notFound('message')
  const message = await loadMessage(deps.db, id)
  if (message === null) notFound('message')
  return message
}

// Drafts and canceled messages can be deleted, except a canceled message that holds today's
// reservation: it may have been sent, and deleting it would hand its quota back.
export async function deleteMessage(deps: Deps, id: string): Promise<void> {
  const now = deps.clock.now()
  const removed = await deps.db
    .prepare(
      `DELETE FROM messages
       WHERE id = ?1 AND (status = 'draft' OR (status = 'canceled' AND (cap_day IS NULL OR cap_day < ?2)))`,
    )
    .bind(id, utcDay(now))
    .run()
  if ((removed.meta.changes ?? 0) > 0) return
  const current = await readVersion(deps.db, id)
  if (current === null) notFound('message')
  if (current.status === 'canceled') {
    invalidState(
      current.status,
      'this message may have been sent today and stays in the log',
      'may_have_been_sent',
    )
  }
  invalidState(current.status, 'only drafts and canceled messages can be deleted')
}
