import type { MiddlewareHandler } from 'hono'
import type { AppBindings } from '../contracts/http'

export const BASE_HEADERS: Readonly<Record<string, string>> = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'X-Robots-Tag': 'noindex, nofollow',
}

export const SPA_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob: https:; font-src 'self' data:; connect-src 'self'; frame-src 'self'; " +
  "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
export const API_CSP = "default-src 'none'; frame-ancestors 'none'"
export const DOWNLOAD_CSP = "default-src 'none'; sandbox"

export const NO_STORE = 'no-store'
export const IMMUTABLE_ASSET_CACHE = 'private, max-age=31536000, immutable'
export const ASSET_CACHE = 'private, max-age=3600'
export const DOWNLOAD_CACHE = 'private, no-store'

export function loginCsp(nonce: string): string {
  return (
    `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src data:; ` +
    "form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
  )
}

function isRedirect(response: Response): boolean {
  return response.status >= 300 && response.status < 400 && response.headers.has('Location')
}

function isHtml(response: Response): boolean {
  return (response.headers.get('Content-Type') ?? '').toLowerCase().startsWith('text/html')
}

function mutable(response: Response): Response {
  return new Response(response.body, response)
}

function applyRedirectProfile(headers: Headers): void {
  headers.delete('Content-Security-Policy')
  headers.set('Cache-Control', NO_STORE)
}

export function withAssetHeaders(response: Response, pathname: string): Response {
  const result = mutable(response)
  if (isRedirect(result)) {
    applyRedirectProfile(result.headers)
    return result
  }
  result.headers.set('Content-Security-Policy', SPA_CSP)
  if (isHtml(result)) {
    result.headers.set('Cache-Control', NO_STORE)
  } else {
    result.headers.set(
      'Cache-Control',
      pathname.startsWith('/assets/') ? IMMUTABLE_ASSET_CACHE : ASSET_CACHE,
    )
  }
  return result
}

function applyProfile(response: Response): void {
  const headers = response.headers
  for (const [name, value] of Object.entries(BASE_HEADERS)) headers.set(name, value)
  if ((headers.get('Content-Disposition') ?? '').toLowerCase().startsWith('attachment')) {
    headers.set('Content-Security-Policy', DOWNLOAD_CSP)
    headers.set('Cache-Control', DOWNLOAD_CACHE)
    return
  }
  if (isRedirect(response)) {
    applyRedirectProfile(headers)
    return
  }
  if (headers.has('Content-Security-Policy')) return
  headers.set('Content-Security-Policy', API_CSP)
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', NO_STORE)
}

export function securityHeadersMiddleware(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    await next()
    const response = mutable(c.res)
    applyProfile(response)
    c.res = undefined
    c.res = response
  }
}
