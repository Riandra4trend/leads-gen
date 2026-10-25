import type { AppContext, AppHono } from '../contracts/http'
import { profileUpdateSchema } from '../contracts/profile'
import { auditStatement, guardedAuditStatement } from '../lib/audit'
import { isAllowedSender } from '../lib/email-address'
import { apiError } from '../lib/errors'
import { downloadHeaders, methodGuard, readBase64Upload, readJson, readQuery } from '../lib/http'
import { KV_UPLOAD_CEILING, reserveKvWrite } from '../lib/kv-budget'
import { isoFromMs, nextUtcMidnight, utcDay } from '../lib/time'
import { actorOf, requireUser } from '../security/gate'
import { actorLabel } from './audit'
import {
  HIGHLIGHTS_JSON_MAX,
  highlightsJson,
  profileRowStatement,
  profileUpdateStatement,
  readProfileRow,
  RESUME_CLEAR_SQL,
  RESUME_INSERT_SQL,
  RESUME_SWITCH_SQL,
  toTProfile,
  type ProfileRow,
} from './profile-repo'
import { requestMeta } from './route-helpers'
import { resumeQuerySchema } from './schemas'

export const RESUME_MAX_BYTES = 5 * 1024 * 1024

const RESUME_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
}
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/i
const PDF_BASE64_PREFIX = 'JVBERi'
const KV_METADATA_FILENAME_MAX = 200

function rowOf(result: D1Result): ProfileRow {
  return result.results[0] as ProfileRow
}

function invalid(field: string, message: string): never {
  throw apiError('validation_failed', message, { fields: { [field]: message } })
}

// Path separators (everything before the last one), control characters and leading dots go.
export function cleanFilename(raw: string): string {
  const base = raw.slice(Math.max(raw.lastIndexOf('/'), raw.lastIndexOf('\\')) + 1)
  let cleaned = ''
  for (const char of base) {
    const code = char.codePointAt(0) ?? 0
    if (code >= 0x20 && code !== 0x7f) cleaned += char
  }
  return cleaned.replace(/^\.+/, '').trim().slice(0, 255)
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot <= 0 ? '' : filename.slice(dot + 1).toLowerCase()
}

async function getProfile(c: AppContext): Promise<Response> {
  return c.json(toTProfile(await readProfileRow(c.var.deps.db)))
}

async function updateProfile(c: AppContext): Promise<Response> {
  const input = await readJson(c, profileUpdateSchema, { mode: 'api' })
  const deps = c.var.deps
  if (!isAllowedSender(input.sender.address, deps.config.senderDomains)) {
    const domains = deps.config.senderDomains.join(', ') || 'no domain (sending is disabled)'
    invalid('sender.address', `must be an address on ${domains}`)
  }
  if (highlightsJson(input).length > HIGHLIGHTS_JSON_MAX) {
    invalid('applicant.highlights', `highlights must fit in ${HIGHLIGHTS_JSON_MAX} characters`)
  }
  const user = requireUser(c)
  const meta = requestMeta(c)
  const db = deps.db
  const [, update, current] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: meta.at,
        actor: actorOf(c),
        action: 'settings.profile_updated',
        subjectType: 'profile',
        summary: `${actorLabel(user)} updated the outreach profile`,
        detail: { version: input.version + 1, sender: input.sender.address },
        ip: meta.ip,
        requestId: meta.requestId,
      },
      'EXISTS (SELECT 1 FROM outreach_profile WHERE id = 1 AND version = ?12)',
      [input.version],
    ),
    profileUpdateStatement(db, input, input.version, user.id, meta.at),
    profileRowStatement(db),
  ])
  const row = rowOf(current)
  if ((update.meta.changes ?? 0) === 0) {
    throw apiError('version_conflict', 'the profile was changed by someone else; reload it', {
      current_version: row.version,
    })
  }
  return c.json(toTProfile(row))
}

// The browser base64-encodes the file and the Worker stores the text as received (no decoding);
// a new attachment row replaces the pointer, so messages created earlier keep their bytes.
async function uploadResume(c: AppContext): Promise<Response> {
  const query = readQuery(c, resumeQuerySchema, 'api')
  const filename = cleanFilename(query.filename)
  if (filename === '') invalid('filename', 'must not be empty')
  const extension = extensionOf(filename)
  const derivedType = Object.hasOwn(RESUME_TYPES, extension) ? RESUME_TYPES[extension] : null
  if (derivedType === null) invalid('filename', 'must end in .pdf, .doc, .docx or .txt')
  const requestedType = query.content_type?.trim() ?? ''
  const contentType = MEDIA_TYPE.test(requestedType) ? requestedType.toLowerCase() : derivedType

  const { body, decodedBytes } = await readBase64Upload(c, { maxDecodedBytes: RESUME_MAX_BYTES })
  const head = new TextDecoder().decode(new Uint8Array(body, 0, Math.min(6, body.byteLength)))
  if (extension === 'pdf' && head !== PDF_BASE64_PREFIX) {
    invalid('body', 'a .pdf resume must be a PDF file')
  }

  const deps = c.var.deps
  const user = requireUser(c)
  const meta = requestMeta(c)
  if (!(await reserveKvWrite(deps.db, utcDay(meta.at), KV_UPLOAD_CEILING))) {
    throw apiError('storage_budget_exhausted', "today's file storage budget is used up", {
      resets_at: isoFromMs(nextUtcMidnight(meta.at)),
    })
  }
  const attachmentId = deps.ids.newId('att')
  const kvKey = `att/${attachmentId}`
  // KV sends metadata in a header, so it carries an ASCII rendering of the name; D1 keeps the real one.
  await deps.files.put(kvKey, body, {
    metadata: {
      filename: filename.replace(/[^\x20-\x7e]/g, '_').slice(0, KV_METADATA_FILENAME_MAX),
      content_type: contentType,
      size_bytes: decodedBytes,
    },
  })
  const db = deps.db
  const results = await db.batch([
    db
      .prepare(RESUME_INSERT_SQL)
      .bind(attachmentId, kvKey, filename, contentType, decodedBytes, user.id, meta.at),
    db.prepare(RESUME_SWITCH_SQL).bind(attachmentId, user.id, meta.at),
    auditStatement(db, {
      at: meta.at,
      actor: actorOf(c),
      action: 'settings.resume_uploaded',
      subjectType: 'profile',
      summary: `${actorLabel(user)} uploaded a resume (${filename})`,
      detail: { attachment_id: attachmentId, size_bytes: decodedBytes, content_type: contentType },
      ip: meta.ip,
      requestId: meta.requestId,
    }),
    profileRowStatement(db),
  ])
  return c.json(toTProfile(rowOf(results[3])))
}

// The old attachment row stays until orphan cleanup, so messages that reference it still send.
async function removeResume(c: AppContext): Promise<Response> {
  const db = c.var.deps.db
  const current = await readProfileRow(db)
  if (current.resume_attachment_id === null) return c.json(toTProfile(current))
  const user = requireUser(c)
  const meta = requestMeta(c)
  const [, , after] = await db.batch([
    guardedAuditStatement(
      db,
      {
        at: meta.at,
        actor: actorOf(c),
        action: 'settings.resume_removed',
        subjectType: 'profile',
        summary: `${actorLabel(user)} removed the resume (${current.resume_filename ?? 'resume'})`,
        detail: { attachment_id: current.resume_attachment_id },
        ip: meta.ip,
        requestId: meta.requestId,
      },
      'EXISTS (SELECT 1 FROM outreach_profile WHERE id = 1 AND resume_attachment_id = ?12)',
      [current.resume_attachment_id],
    ),
    db.prepare(RESUME_CLEAR_SQL).bind(current.resume_attachment_id, user.id, meta.at),
    profileRowStatement(db),
  ])
  return c.json(toTProfile(rowOf(after)))
}

async function resumeContent(c: AppContext): Promise<Response> {
  const row = await readProfileRow(c.var.deps.db)
  if (row.resume_attachment_id === null || row.resume_kv_key === null) {
    throw apiError('not_found', 'no resume has been uploaded')
  }
  const content = await c.var.deps.files.get(row.resume_kv_key, 'stream')
  if (content === null) throw apiError('not_found', 'the resume content is missing')
  const filename = row.resume_filename ?? 'resume.pdf'
  return new Response(content, {
    headers: {
      ...downloadHeaders(filename, 'text/plain'),
      'X-Attachment-Filename': encodeURIComponent(filename),
      'X-Attachment-Content-Type': row.resume_content_type ?? 'application/octet-stream',
    },
  })
}

export function profileRoutes(router: AppHono): void {
  router.get('/api/profile', getProfile)
  router.put('/api/profile', updateProfile)
  methodGuard(router, '/api/profile', ['GET', 'PUT'])
  router.put('/api/profile/resume', uploadResume)
  router.delete('/api/profile/resume', removeResume)
  methodGuard(router, '/api/profile/resume', ['PUT', 'DELETE'])
  router.get('/api/profile/resume/content', resumeContent)
  methodGuard(router, '/api/profile/resume/content', ['GET'])
}
