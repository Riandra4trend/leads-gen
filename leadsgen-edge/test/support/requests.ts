import { toRequest, type IncomingRequest } from './worker'

export const APP_ORIGIN = 'https://sales.weaveward.com'

type HeaderMap = Record<string, string>

function headerMap(headers: HeadersInit | undefined): HeaderMap {
  return Object.fromEntries(new Headers(headers).entries())
}

export function sameOrigin(init: RequestInit = {}): RequestInit {
  const headers = headerMap(init.headers)
  headers['sec-fetch-site'] ??= 'same-origin'
  if (init.body !== undefined && init.body !== null) headers['content-type'] ??= 'application/json'
  return { ...init, headers }
}

export type JsonRequestOptions = {
  method?: string
  body?: unknown
  cookie?: string
  headers?: HeaderMap
}

export function jsonRequest(path: string, options: JsonRequestOptions = {}): IncomingRequest {
  const headers: HeaderMap = { ...options.headers }
  if (options.cookie !== undefined) headers.cookie = options.cookie
  const body = options.body === undefined ? undefined : JSON.stringify(options.body)
  return toRequest(path, sameOrigin({ method: options.method ?? 'POST', headers, body }))
}

export function getRequest(path: string, options: { cookie?: string; headers?: HeaderMap } = {}) {
  const headers: HeaderMap = { ...options.headers }
  if (options.cookie !== undefined) headers.cookie = options.cookie
  return toRequest(path, { method: 'GET', headers })
}

export function formRequest(
  path: string,
  fields: Record<string, string>,
  options: { cookie?: string; headers?: HeaderMap; ip?: string } = {},
): IncomingRequest {
  const headers: HeaderMap = {
    'content-type': 'application/x-www-form-urlencoded',
    'sec-fetch-site': 'same-origin',
    ...options.headers,
  }
  if (options.cookie !== undefined) headers.cookie = options.cookie
  if (options.ip !== undefined) headers['cf-connecting-ip'] = options.ip
  return toRequest(path, { method: 'POST', headers, body: new URLSearchParams(fields).toString() })
}
