import type { MiddlewareHandler } from 'hono'
import { loginPageResponse } from '../auth/login-page'
import type { AppConfig } from '../config'
import type { AppBindings } from '../contracts/http'

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const WEBHOOK_PATH = '/api/webhooks/resend'

export function isTrustedUnsafeRequest(request: Request, config: AppConfig): boolean {
  const site = request.headers.get('Sec-Fetch-Site')
  if (site !== null) return site === 'same-origin'
  const origin = request.headers.get('Origin')
  return origin !== null && config.allowedOrigins.has(origin)
}

export function csrfMiddleware(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase()
    const pathname = new URL(c.req.url).pathname
    if (!UNSAFE_METHODS.has(method) || (method === 'POST' && pathname === WEBHOOK_PATH)) {
      return next()
    }
    const { deps } = c.var
    if (isTrustedUnsafeRequest(c.req.raw, deps.config)) return next()
    deps.log.warn('csrf.rejected', {
      method,
      path: pathname,
      sec_fetch_site: c.req.header('Sec-Fetch-Site') ?? null,
      origin_present: c.req.header('Origin') !== undefined,
    })
    if (pathname === '/login') {
      return loginPageResponse(403, {
        next: '/',
        error: 'blocked',
        email: '',
        retryAfterMinutes: null,
      })
    }
    return c.json({ error: 'cross-site request blocked', code: 'csrf_rejected' }, 403)
  }
}
