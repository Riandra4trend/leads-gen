import { z } from 'zod'
import type { TAttachmentMeta } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import { apiError } from '../lib/errors'
import {
  created,
  downloadHeaders,
  methodGuard,
  noContent,
  ok,
  readBase64Upload,
  readQuery,
} from '../lib/http'
import { KV_UPLOAD_CEILING, reserveKvDelete, reserveKvWrite } from '../lib/kv-budget'
import { isoFromMs, nextUtcMidnight, utcDay } from '../lib/time'
import { requireUser } from '../security/gate'
import { notFound, pathParam } from './api-helpers'

export const ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024
export const REFUSED_EXTENSIONS: readonly string[] = [
  'exe',
  'bat',
  'cmd',
  'com',
  'scr',
  'js',
  'vbs',
  'ps1',
  'msi',
  'jar',
  'apk',
  'dll',
  'lnk',
  'iso',
]
const FILENAME_MAX = 255
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,62}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,62}$/
const DEFAULT_CONTENT_TYPE = 'application/octet-stream'

type AttachmentRow = {
  id: string
  kv_key: string
  filename: string
  content_type: string
  size_bytes: number
}

const SELECT_SENDABLE = `SELECT id, kv_key, filename, content_type, size_bytes FROM attachments
WHERE id = ?1 AND purpose IN ('outbound', 'resume')`

const ATTACHMENT_IN_USE_SQL = `SELECT
  EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id = ?1)
  OR EXISTS (SELECT 1 FROM campaign_attachments WHERE attachment_id = ?1)
  OR EXISTS (SELECT 1 FROM outreach_profile WHERE resume_attachment_id = ?1) AS in_use`

const DELETE_UNREFERENCED_SQL = `DELETE FROM attachments WHERE id = ?1 AND purpose IN ('outbound', 'resume')
  AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM campaign_attachments WHERE attachment_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM outreach_profile WHERE resume_attachment_id = ?1)`

export function attachmentKvKey(id: string): string {
  return `att/${id}`
}

// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_CHARS = /[/\\\u0000-\u001f\u007f]/g

// Path separators, control characters and leading dots go; the result fits the 255-character column.
export function cleanFilename(input: string): string {
  const cleaned = input.replace(UNSAFE_FILENAME_CHARS, '').trim().replace(/^\.+/, '').trim()
  return Array.from(cleaned).slice(0, FILENAME_MAX).join('')
}

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.')
  return dot === -1 ? '' : filename.slice(dot + 1).toLowerCase()
}

export function cleanContentType(input: string | undefined): string | null {
  const type = (input ?? '').split(';')[0].trim().toLowerCase()
  if (type === '') return DEFAULT_CONTENT_TYPE
  return CONTENT_TYPE.test(type) ? type : null
}

export function toAttachmentMeta(row: AttachmentRow): TAttachmentMeta {
  return {
    id: row.id,
    filename: row.filename,
    content_type: row.content_type,
    size_bytes: row.size_bytes,
  }
}

const uploadQuerySchema = z.object({
  filename: z.string().max(1024),
  content_type: z.string().max(255).optional(),
})

async function findSendable(db: D1Database, id: string): Promise<AttachmentRow | null> {
  return db.prepare(SELECT_SENDABLE).bind(id).first<AttachmentRow>()
}

async function uploadAttachment(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const query = readQuery(c, uploadQuerySchema, 'api')
  const filename = cleanFilename(query.filename)
  if (filename === '') {
    throw apiError('validation_failed', 'a file name is required', {
      fields: { filename: 'must not be blank' },
    })
  }
  const extension = extensionOf(filename)
  if (REFUSED_EXTENSIONS.includes(extension)) {
    throw apiError('validation_failed', `.${extension} files cannot be attached`, {
      fields: { filename: `.${extension} files are not allowed` },
    })
  }
  const contentType = cleanContentType(query.content_type)
  if (contentType === null) {
    throw apiError(
      'validation_failed',
      'content_type must be a MIME type such as application/pdf',
      {
        fields: { content_type: 'must be a MIME type' },
      },
    )
  }
  const upload = await readBase64Upload(c, { maxDecodedBytes: ATTACHMENT_MAX_BYTES })
  const { deps } = c.var
  const now = deps.clock.now()
  if (!(await reserveKvWrite(deps.db, utcDay(now), KV_UPLOAD_CEILING))) {
    throw apiError(
      'storage_budget_exhausted',
      "today's upload budget is used up; try again tomorrow",
      {
        resets_at: isoFromMs(nextUtcMidnight(now)),
      },
    )
  }
  const id = deps.ids.newId('att')
  const key = attachmentKvKey(id)
  // The row goes first: a failed upload leaves an unreferenced row for orphan cleanup, never an
  // unreachable KV object.
  await deps.db
    .prepare(
      `INSERT INTO attachments (id, kv_key, purpose, encoding, filename, content_type, size_bytes, created_by, created_at)
       VALUES (?1, ?2, 'outbound', 'base64', ?3, ?4, ?5, ?6, ?7)`,
    )
    .bind(id, key, filename, contentType, upload.decodedBytes, user.id, now)
    .run()
  try {
    // KV metadata travels in a header, so it stays ASCII; D1 keeps the real file name.
    const asciiName = filename.replace(/[^\x20-\x7e]/g, '_')
    await deps.files.put(key, upload.body, {
      metadata: { filename: asciiName, content_type: contentType, size_bytes: upload.decodedBytes },
    })
  } catch (error) {
    await deps.db.prepare('DELETE FROM attachments WHERE id = ?1').bind(id).run()
    throw error
  }
  return created(c, {
    id,
    filename,
    content_type: contentType,
    size_bytes: upload.decodedBytes,
  } satisfies TAttachmentMeta)
}

async function getAttachment(c: AppContext): Promise<Response> {
  const row = await findSendable(c.var.deps.db, pathParam(c, 'id'))
  if (row === null) notFound('attachment')
  return ok(c, toAttachmentMeta(row))
}

// The body stays base64 text; the browser decodes it into a Blob, so the Worker spends no CPU.
async function downloadAttachment(c: AppContext): Promise<Response> {
  const { db, files } = c.var.deps
  const row = await findSendable(db, pathParam(c, 'id'))
  if (row === null) notFound('attachment')
  const content = await files.get(row.kv_key, 'stream')
  if (content === null) notFound('attachment content')
  return new Response(content, {
    status: 200,
    headers: {
      ...downloadHeaders(`${row.filename}.b64.txt`, 'text/plain'),
      'X-Attachment-Filename': encodeURIComponent(row.filename),
      'X-Attachment-Content-Type': row.content_type,
    },
  })
}

async function deleteAttachment(c: AppContext): Promise<Response> {
  requireUser(c)
  const id = pathParam(c, 'id')
  const { db, files, clock, log } = c.var.deps
  const [found, usage] = await db.batch([
    db.prepare(SELECT_SENDABLE).bind(id),
    db.prepare(ATTACHMENT_IN_USE_SQL).bind(id),
  ])
  const row = found.results[0] as AttachmentRow | undefined
  if (row === undefined) notFound('attachment')
  const inUse = (usage.results[0] as { in_use: number } | undefined)?.in_use === 1
  if (inUse) {
    throw apiError(
      'invalid_state',
      'the attachment is still used by a message, campaign or profile',
      {
        reason: 'in_use',
      },
    )
  }
  // Without a delete slot the unreferenced row stays, and orphan cleanup removes row and object later.
  if (!(await reserveKvDelete(db, utcDay(clock.now())))) return noContent(c)
  const removed = await db.prepare(DELETE_UNREFERENCED_SQL).bind(id).run()
  if ((removed.meta.changes ?? 0) === 0) {
    throw apiError(
      'invalid_state',
      'the attachment is still used by a message, campaign or profile',
      {
        reason: 'in_use',
      },
    )
  }
  try {
    await files.delete(row.kv_key)
  } catch (error) {
    log.error('attachment.kv_delete_failed', { attachment_id: id, error })
  }
  return noContent(c)
}

export function registerAttachmentRoutes(router: AppHono): void {
  router.put('/api/mail/attachments', uploadAttachment)
  methodGuard(router, '/api/mail/attachments', ['PUT'])
  router.get('/api/mail/attachments/:id', getAttachment)
  router.delete('/api/mail/attachments/:id', deleteAttachment)
  methodGuard(router, '/api/mail/attachments/:id', ['GET', 'DELETE'])
  router.get('/api/mail/attachments/:id/content', downloadAttachment)
  methodGuard(router, '/api/mail/attachments/:id/content', ['GET'])
}
