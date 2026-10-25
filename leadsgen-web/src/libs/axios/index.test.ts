import {
  AxiosError,
  AxiosHeaders,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'
import { describe, expect, it, vi } from 'vitest'
import { shouldRetry } from '@/libs/query-client'
import {
  apiClient,
  createUnauthorizedHandler,
  errorCode,
  errorDetails,
  errorFields,
  errorMessage,
  FEATURE_UNAVAILABLE,
  loginUrl,
  rejectHtmlResponse,
} from './index'

const CONFIG = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig

function response(status: number, data: unknown, contentType: string): AxiosResponse {
  return {
    status,
    statusText: '',
    data,
    headers: { 'content-type': contentType },
    config: CONFIG,
  }
}

function httpError(status: number, data: unknown = {}): AxiosError {
  return new AxiosError(
    `Request failed with status code ${status}`,
    'ERR_BAD_REQUEST',
    CONFIG,
    {},
    response(status, data, 'application/json'),
  )
}

function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ])
}

describe('401 handling', () => {
  const at =
    (pathname: string, search = '') =>
    () => ({ pathname, search })

  it('sends the browser to the login page with the current path as next', async () => {
    const navigate = vi.fn()
    const handle = createUnauthorizedHandler(navigate, at('/mail/inbox', '?id=inb_1&view=all'))
    const pending = handle(httpError(401))
    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      '/login?next=%2Fmail%2Finbox%3Fid%3Dinb_1%26view%3Dall',
    )
    expect(await settlesWithin(pending, 20)).toBe(false)
  })

  it('redirects only once when several requests fail together', async () => {
    const navigate = vi.fn()
    const handle = createUnauthorizedHandler(navigate, at('/explore'))
    const first = handle(httpError(401))
    const second = handle(httpError(401))
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(await settlesWithin(Promise.race([first, second]), 20)).toBe(false)
  })

  it('does not loop when already on the login page', async () => {
    const navigate = vi.fn()
    const handle = createUnauthorizedHandler(navigate, at('/login', '?next=%2F'))
    const error = httpError(401)
    await expect(handle(error)).rejects.toBe(error)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('passes every other error through unchanged', async () => {
    const navigate = vi.fn()
    const handle = createUnauthorizedHandler(navigate, at('/mail/sent'))
    for (const status of [400, 403, 404, 409, 500]) {
      const error = httpError(status, { error: 'nope' })
      await expect(handle(error)).rejects.toBe(error)
    }
    const plain = new Error('network down')
    await expect(handle(plain)).rejects.toBe(plain)
    expect(navigate).not.toHaveBeenCalled()
  })

  it('builds the login URL from path and query', () => {
    expect(loginUrl({ pathname: '/', search: '' })).toBe('/login?next=%2F')
    expect(loginUrl({ pathname: '/campaigns/cmp_1', search: '?step=review' })).toBe(
      '/login?next=%2Fcampaigns%2Fcmp_1%3Fstep%3Dreview',
    )
  })

  it('does not retry 401 and 403 and retries other failures once', () => {
    expect(shouldRetry(0, httpError(401))).toBe(false)
    expect(shouldRetry(0, httpError(403))).toBe(false)
    expect(shouldRetry(0, httpError(500))).toBe(true)
    expect(shouldRetry(0, new Error('offline'))).toBe(true)
    expect(shouldRetry(1, httpError(500))).toBe(false)
  })
})

describe('HTML guard', () => {
  it('rejects an HTML answer to an API call', async () => {
    const html = response(200, '<!doctype html><html></html>', 'text/html; charset=utf-8')
    await expect(rejectHtmlResponse(html)).rejects.toThrow(FEATURE_UNAVAILABLE)
  })

  it('keeps JSON and download answers', () => {
    const json = response(200, { status: 'ok' }, 'application/json')
    const download = response(200, 'aGVsbG8=', 'text/plain')
    expect(rejectHtmlResponse(json)).toBe(json)
    expect(rejectHtmlResponse(download)).toBe(download)
  })

  it('is installed on the shared client', async () => {
    const adapter = async (config: InternalAxiosRequestConfig) => ({
      ...response(200, '<!doctype html>', 'text/html'),
      config,
    })
    await expect(apiClient.get('/mail/counts', { adapter })).rejects.toThrow(FEATURE_UNAVAILABLE)
    const ok = await apiClient.get('/health', {
      adapter: async (config) => ({
        ...response(200, { status: 'ok' }, 'application/json'),
        config,
      }),
    })
    expect(ok.data).toEqual({ status: 'ok' })
  })
})

describe('error helpers', () => {
  const edgeError = httpError(400, {
    error: 'validation failed',
    code: 'validation_failed',
    details: { fields: { 'to.0': 'not a valid address' } },
  })

  it('reads the edge error shape', () => {
    expect(errorMessage(edgeError)).toBe('validation failed')
    expect(errorCode(edgeError)).toBe('validation_failed')
    expect(errorFields(edgeError)).toEqual({ 'to.0': 'not a valid address' })
  })

  it('reads the legacy error shape', () => {
    const legacy = httpError(409, { error: 'a hunt is already running' })
    expect(errorMessage(legacy)).toBe('a hunt is already running')
    expect(errorCode(legacy)).toBeNull()
    expect(errorFields(legacy)).toEqual({})
  })

  it('reads typed details', () => {
    const capped = httpError(409, {
      error: 'daily cap reached',
      code: 'daily_cap_reached',
      details: { sent_today: 50, daily_cap: 50, resets_at: '2026-10-26T00:00:00.000Z' },
    })
    expect(errorDetails<{ resets_at: string }>(capped).resets_at).toBe('2026-10-26T00:00:00.000Z')
    expect(errorDetails(new Error('x'))).toEqual({})
  })

  it('falls back for non-HTTP errors', () => {
    expect(errorMessage(new Error('offline'))).toBe('offline')
    expect(errorMessage('weird')).toBe('Something went wrong')
    expect(errorCode(new Error('offline'))).toBeNull()
  })
})
