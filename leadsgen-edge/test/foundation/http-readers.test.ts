import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { appErrorHandler } from '../../src/app'
import type { AppBindings } from '../../src/contracts/http'
import {
  downloadHeaders,
  methodGuard,
  queryBool,
  queryUsize,
  readBase64Upload,
  readJson,
  readQuery,
} from '../../src/lib/http'

const startupSchema = z.object({
  startup: z.object({ slug: z.string(), industries: z.array(z.string()) }),
  limit: z.number().int().min(0).nullable().optional(),
})

const querySchema = z.object({
  batch: z.string(),
  page: queryUsize.optional(),
  hide_contacted: queryBool.optional(),
})

function app() {
  const router = new Hono<AppBindings>()
  router.onError(appErrorHandler)
  router.post('/api/legacy', async (c) =>
    c.json(await readJson(c, startupSchema, { mode: 'legacy' })),
  )
  router.post('/api/new', async (c) => c.json(await readJson(c, startupSchema, { mode: 'api' })))
  router.post('/api/small', async (c) =>
    c.json(await readJson(c, z.object({}), { mode: 'api', maxBytes: 16 })),
  )
  router.get('/api/legacy-query', (c) => c.json(readQuery(c, querySchema, 'legacy')))
  router.get('/api/new-query', (c) => c.json(readQuery(c, querySchema, 'api')))
  router.put('/api/upload', async (c) => {
    const { decodedBytes } = await readBase64Upload(c, { maxDecodedBytes: 6 })
    return c.json({ decodedBytes })
  })
  methodGuard(router, '/api/legacy', ['POST'])
  methodGuard(router, '/api/legacy-query', ['GET'])
  return router
}

const VALID = { startup: { slug: 'acme', industries: ['B2B'] } }

async function call(path: string, init: RequestInit = {}) {
  const response = await app().request(`https://sales.weaveward.com${path}`, init)
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

function post(path: string, body: string, contentType: string | null = 'application/json') {
  const headers: Record<string, string> =
    contentType === null ? {} : { 'content-type': contentType }
  return call(path, { method: 'POST', headers, body })
}

describe('legacy body reader (axum statuses as JSON)', () => {
  it('accepts a valid body and ignores unknown fields', async () => {
    const result = await post('/api/legacy', JSON.stringify({ ...VALID, extra: true }))
    expect(result).toEqual({ status: 200, body: VALID })
  })

  it('415 without a JSON content type, even with no body', async () => {
    const text = 'Expected request with `Content-Type: application/json`'
    expect(await post('/api/legacy', JSON.stringify(VALID), 'text/plain')).toEqual({
      status: 415,
      body: { error: text },
    })
    expect(await call('/api/legacy', { method: 'POST' })).toEqual({
      status: 415,
      body: { error: text },
    })
  })

  it('accepts application/*+json and charset parameters', async () => {
    expect(
      (await post('/api/legacy', JSON.stringify(VALID), 'application/json; charset=utf-8')).status,
    ).toBe(200)
    expect(
      (await post('/api/legacy', JSON.stringify(VALID), 'application/vnd.api+json')).status,
    ).toBe(200)
  })

  it('400 on a JSON syntax error, including an empty body', async () => {
    const broken = await post('/api/legacy', '{"startup":')
    expect(broken.status).toBe(400)
    expect(String(broken.body.error)).toMatch(/^Failed to parse the request body as JSON: /)
    expect((await post('/api/legacy', '')).status).toBe(400)
  })

  it('422 on a wrong shape', async () => {
    const missing = await post('/api/legacy', JSON.stringify({ startup: { slug: 'acme' } }))
    expect(missing.status).toBe(422)
    expect(String(missing.body.error)).toMatch(
      /^Failed to deserialize the JSON body into the target type: startup\.industries/,
    )
    const negative = await post('/api/legacy', JSON.stringify({ ...VALID, limit: -1 }))
    expect(negative.status).toBe(422)
    expect((await post('/api/legacy', '[]')).status).toBe(422)
  })

  it('413 above 2 MiB', async () => {
    const huge = JSON.stringify({ ...VALID, pad: 'x'.repeat(2 * 1024 * 1024) })
    expect(await post('/api/legacy', huge)).toEqual({
      status: 413,
      body: { error: 'Failed to buffer the request body: length limit exceeded' },
    })
  })
})

describe('api body reader', () => {
  it('rejects a body without a JSON content type with 415', async () => {
    const result = await post('/api/new', JSON.stringify(VALID), 'text/plain')
    expect(result.status).toBe(415)
    expect(result.body.code).toBe('unsupported_media_type')
  })

  it('treats an empty body without content type as {}', async () => {
    const result = await call('/api/small', { method: 'POST' })
    expect(result).toEqual({ status: 200, body: {} })
  })

  it('400 validation_failed with field paths for syntax and shape errors', async () => {
    const syntax = await post('/api/new', '{oops')
    expect(syntax.status).toBe(400)
    expect(syntax.body.code).toBe('validation_failed')
    const shape = await post('/api/new', JSON.stringify({ startup: { slug: 1, industries: [2] } }))
    expect(shape.status).toBe(400)
    expect(shape.body.code).toBe('validation_failed')
    expect(shape.body.details).toMatchObject({
      fields: { 'startup.slug': expect.any(String), 'startup.industries.0': expect.any(String) },
    })
  })

  it('413 payload_too_large above its limit', async () => {
    const result = await post('/api/small', JSON.stringify({ pad: 'x'.repeat(64) }))
    expect(result.status).toBe(413)
    expect(result.body.code).toBe('payload_too_large')
  })
})

describe('query reader', () => {
  it('parses declared keys and ignores unknown ones', async () => {
    const result = await call('/api/legacy-query?batch=W24&page=2&hide_contacted=true&x=1')
    expect(result).toEqual({ status: 200, body: { batch: 'W24', page: 2, hide_contacted: true } })
  })

  it.each([
    ['missing required key', '/api/legacy-query?page=1'],
    ['page=abc', '/api/legacy-query?batch=W24&page=abc'],
    ['empty page', '/api/legacy-query?batch=W24&page='],
    ['negative page', '/api/legacy-query?batch=W24&page=-1'],
    ['hide_contacted=1', '/api/legacy-query?batch=W24&hide_contacted=1'],
    ['a repeated declared key', '/api/legacy-query?batch=W24&page=1&page=2'],
  ])('legacy 400 for %s', async (_name, path) => {
    const result = await call(path)
    expect(result.status).toBe(400)
    expect(String(result.body.error)).toMatch(/^Failed to deserialize query string: /)
    expect(result.body.code).toBeUndefined()
  })

  it('names the duplicate field like serde', async () => {
    const result = await call('/api/legacy-query?batch=a&batch=b')
    expect(result.body.error).toBe('Failed to deserialize query string: duplicate field `batch`')
  })

  it('a repeated unknown key is ignored', async () => {
    expect((await call('/api/legacy-query?batch=a&x=1&x=2')).status).toBe(200)
  })

  it('api mode answers 400 validation_failed', async () => {
    const result = await call('/api/new-query?batch=W24&page=-1')
    expect(result.status).toBe(400)
    expect(result.body.code).toBe('validation_failed')
  })
})

describe('base64 uploads', () => {
  function put(body: string, headers: Record<string, string>) {
    return call('/api/upload', { method: 'PUT', body, headers })
  }

  it('accepts base64 text and computes the decoded size without decoding', async () => {
    expect(await put('JVBERg==', { 'content-type': 'text/plain', 'content-length': '8' })).toEqual({
      status: 200,
      body: { decodedBytes: 4 },
    })
    expect(
      await put('JVBERi0x', { 'content-type': 'text/plain; charset=utf-8', 'content-length': '8' }),
    ).toEqual({ status: 200, body: { decodedBytes: 6 } })
  })

  it('requires text/plain', async () => {
    const result = await put('JVBERg==', {
      'content-type': 'application/json',
      'content-length': '8',
    })
    expect(result.status).toBe(415)
  })

  it('requires a Content-Length within the limit', async () => {
    expect((await put('JVBERg==', { 'content-type': 'text/plain' })).status).toBe(400)
    const tooLong = await put('JVBERg==', {
      'content-type': 'text/plain',
      'content-length': '7000001',
    })
    expect(tooLong.status).toBe(413)
  })

  it('rejects non-base64 bodies and oversize files', async () => {
    expect(
      (await put('not base64!', { 'content-type': 'text/plain', 'content-length': '11' })).status,
    ).toBe(400)
    expect((await put('abc', { 'content-type': 'text/plain', 'content-length': '3' })).status).toBe(
      400,
    )
    const oversize = await put('JVBERi0xLjQK', {
      'content-type': 'text/plain',
      'content-length': '12',
    })
    expect(oversize.status).toBe(413)
    expect(oversize.body.code).toBe('payload_too_large')
  })
})

describe('method guard and download headers', () => {
  it('answers 405 JSON with Allow for a known path', async () => {
    const response = await app().request('https://sales.weaveward.com/api/legacy-query', {
      method: 'DELETE',
    })
    expect(response.status).toBe(405)
    expect(response.headers.get('Allow')).toBe('GET, HEAD')
    expect(await response.json()).toEqual({
      error: 'method not allowed',
      code: 'method_not_allowed',
    })
  })

  it('builds attachment headers with an ASCII fallback and RFC 5987 name', () => {
    const headers = downloadHeaders('résumé (final).pdf', 'application/octet-stream')
    expect(headers['Content-Disposition']).toBe(
      'attachment; filename="r_sum_ (final).pdf"; filename*=UTF-8\'\'r%C3%A9sum%C3%A9%20%28final%29.pdf',
    )
    expect(headers['Content-Type']).toBe('application/octet-stream')
    expect(downloadHeaders('a.txt', 'text/plain')['Content-Type']).toBe('text/plain; charset=utf-8')
    expect(headers['Cache-Control']).toBe('private, no-store')
  })
})
