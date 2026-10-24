import { z } from 'zod'
import type { AppContext, AppHono } from '../contracts/http'
import { decodedLengthFor, isLikelyBase64, paddingOf } from './base64'
import { apiError, LegacyError } from './errors'

export type BodyMode = 'legacy' | 'api'

export const LEGACY_BODY_LIMIT = 2 * 1024 * 1024
export const API_BODY_LIMIT = 256 * 1024
export const UPLOAD_CONTENT_LENGTH_LIMIT = 7_000_000

const LEGACY_CONTENT_TYPE = 'Expected request with `Content-Type: application/json`'
const LEGACY_TOO_LARGE = 'Failed to buffer the request body: length limit exceeded'
const BASE64_SAMPLE_BYTES = 1024

export class BodyTooLargeError extends Error {}

function mediaType(header: string | undefined): string {
  return (header ?? '').split(';')[0].trim().toLowerCase()
}

function isJsonContentType(header: string | undefined): boolean {
  const type = mediaType(header)
  return type === 'application/json' || (type.startsWith('application/') && type.endsWith('+json'))
}

export async function readCappedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = request.headers.get('Content-Length')
  if (declared !== null && Number(declared) > maxBytes) throw new BodyTooLargeError()
  if (request.body === null) return new Uint8Array()
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw new BodyTooLargeError()
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

function issuePath(issue: z.core.$ZodIssue): string {
  return issue.path.map(String).join('.')
}

function firstIssueDetail(error: z.ZodError): string {
  const issue = error.issues[0]
  if (issue === undefined) return 'invalid value'
  const path = issuePath(issue)
  return path === '' ? issue.message : `${path}: ${issue.message}`
}

export function fieldErrors(error: z.ZodError): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const issue of error.issues) {
    const path = issuePath(issue) || 'body'
    fields[path] ??= issue.message
  }
  return fields
}

function validationFailed(error: z.ZodError): never {
  throw apiError('validation_failed', firstIssueDetail(error), { fields: fieldErrors(error) })
}

export async function readJson<T>(
  c: AppContext,
  schema: z.ZodType<T>,
  options: { mode: BodyMode; maxBytes?: number },
): Promise<T> {
  const { mode } = options
  const maxBytes = options.maxBytes ?? (mode === 'legacy' ? LEGACY_BODY_LIMIT : API_BODY_LIMIT)
  const isJson = isJsonContentType(c.req.header('Content-Type'))
  if (mode === 'legacy' && !isJson) throw new LegacyError(415, LEGACY_CONTENT_TYPE)

  let bytes: Uint8Array
  try {
    bytes = await readCappedBytes(c.req.raw, maxBytes)
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error
    if (mode === 'legacy') throw new LegacyError(413, LEGACY_TOO_LARGE)
    throw apiError('payload_too_large', `request body exceeds ${maxBytes} bytes`, {
      max_bytes: maxBytes,
    })
  }

  let value: unknown = {}
  if (mode === 'legacy' || bytes.byteLength > 0) {
    if (!isJson) throw apiError('unsupported_media_type', LEGACY_CONTENT_TYPE)
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes))
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      if (mode === 'legacy') {
        throw new LegacyError(400, `Failed to parse the request body as JSON: ${detail}`)
      }
      throw apiError('validation_failed', `request body is not valid JSON: ${detail}`, {
        fields: { body: 'must be valid JSON' },
      })
    }
  }

  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  if (mode === 'legacy') {
    throw new LegacyError(
      422,
      `Failed to deserialize the JSON body into the target type: ${firstIssueDetail(parsed.error)}`,
    )
  }
  return validationFailed(parsed.error)
}

function declaredKeys(schema: z.ZodType): readonly string[] | null {
  if (schema instanceof z.ZodObject) return Object.keys(schema.shape)
  if (schema instanceof z.ZodPipe && schema.in instanceof z.ZodObject) {
    return Object.keys(schema.in.shape)
  }
  return null
}

export function readQuery<T>(c: AppContext, schema: z.ZodType<T>, mode: BodyMode): T {
  const declared = declaredKeys(schema)
  const raw: Record<string, string> = {}
  for (const [key, value] of new URL(c.req.url).searchParams) {
    if (declared !== null && !declared.includes(key)) continue
    if (Object.hasOwn(raw, key)) {
      if (mode === 'legacy') {
        throw new LegacyError(400, `Failed to deserialize query string: duplicate field \`${key}\``)
      }
      throw apiError('validation_failed', `duplicate query parameter \`${key}\``, {
        fields: { [key]: 'must not be repeated' },
      })
    }
    raw[key] = value
  }
  const parsed = schema.safeParse(raw)
  if (parsed.success) return parsed.data
  if (mode === 'legacy') {
    throw new LegacyError(
      400,
      `Failed to deserialize query string: ${firstIssueDetail(parsed.error)}`,
    )
  }
  return validationFailed(parsed.error)
}

export const queryUsize = z.string().transform((value, ctx) => {
  if (value === '') {
    ctx.addIssue({ code: 'custom', message: 'cannot parse integer from empty string' })
    return z.NEVER
  }
  if (!/^\d+$/.test(value)) {
    ctx.addIssue({ code: 'custom', message: 'invalid digit found in string' })
    return z.NEVER
  }
  const number = Number(value)
  if (!Number.isSafeInteger(number)) {
    ctx.addIssue({ code: 'custom', message: 'number too large to fit in target type' })
    return z.NEVER
  }
  return number
})

export const queryBool = z.string().transform((value, ctx) => {
  if (value === 'true') return true
  if (value === 'false') return false
  ctx.addIssue({ code: 'custom', message: 'provided string was not `true` or `false`' })
  return z.NEVER
})

function asciiOf(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return text
}

export async function readBase64Upload(
  c: AppContext,
  options: { maxDecodedBytes: number },
): Promise<{ body: ArrayBuffer; decodedBytes: number }> {
  if (mediaType(c.req.header('Content-Type')) !== 'text/plain') {
    throw apiError(
      'unsupported_media_type',
      'uploads must be base64 text (Content-Type: text/plain)',
    )
  }
  const declared = c.req.header('Content-Length')
  if (declared === undefined || !/^\d+$/.test(declared)) {
    throw apiError('validation_failed', 'Content-Length is required for uploads', {
      fields: { body: 'Content-Length is required' },
    })
  }
  if (Number(declared) > UPLOAD_CONTENT_LENGTH_LIMIT) {
    throw apiError('payload_too_large', 'upload is too large', {
      max_bytes: options.maxDecodedBytes,
    })
  }
  const body = await c.req.raw.arrayBuffer()
  const bytes = new Uint8Array(body)
  const head = asciiOf(bytes.subarray(0, BASE64_SAMPLE_BYTES))
  const tail = asciiOf(bytes.subarray(Math.max(0, bytes.byteLength - BASE64_SAMPLE_BYTES)))
  const valid =
    bytes.byteLength > 0 &&
    bytes.byteLength % 4 === 0 &&
    bytes.byteLength <= UPLOAD_CONTENT_LENGTH_LIMIT &&
    isLikelyBase64(head.replace(/=+$/, '')) &&
    isLikelyBase64(tail)
  if (!valid) {
    throw apiError('validation_failed', 'upload body must be standard base64 text', {
      fields: { body: 'must be base64' },
    })
  }
  const decodedBytes = decodedLengthFor(bytes.byteLength, paddingOf(tail))
  if (decodedBytes > options.maxDecodedBytes) {
    throw apiError('payload_too_large', `file exceeds ${options.maxDecodedBytes} bytes`, {
      max_bytes: options.maxDecodedBytes,
    })
  }
  return { body, decodedBytes }
}

export function ok(c: AppContext, body: unknown): Response {
  return c.json(body as object, 200)
}

export function created(c: AppContext, body: unknown): Response {
  return c.json(body as object, 201)
}

export function noContent(c: AppContext): Response {
  return c.body(null, 204)
}

export function methodGuard(app: AppHono, path: string, methods: readonly string[]): void {
  const upper = methods.map((method) => method.toUpperCase())
  const allow = [...new Set(upper.includes('GET') ? [...upper, 'HEAD'] : upper)].join(', ')
  app.all(path, () => {
    throw apiError('method_not_allowed', 'method not allowed', undefined, { Allow: allow })
  })
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function downloadHeaders(
  filename: string,
  contentType: 'application/octet-stream' | 'text/plain',
): Record<string, string> {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download'
  return {
    'Content-Disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeRfc5987(filename)}`,
    'Content-Type':
      contentType === 'text/plain' ? 'text/plain; charset=utf-8' : 'application/octet-stream',
    'Cache-Control': 'private, no-store',
  }
}
