import type { MiddlewareHandler } from 'hono'
import { clearSessionCookie, hasSessionCookie, readSessionToken } from '../auth/cookies'
import { resolveSession } from '../auth/sessions'
import type { AppBindings, AppContext, SessionUser } from '../contracts/http'
import type { AuditActor } from '../lib/audit'
import { apiError } from '../lib/errors'

export type PublicRoute = { methods: readonly string[]; path: string }

export const PUBLIC_ROUTES: readonly PublicRoute[] = [
  { methods: ['GET', 'HEAD'], path: '/login' },
  { methods: ['POST'], path: '/login' },
  { methods: ['POST'], path: '/api/webhooks/resend' },
  { methods: ['GET', 'HEAD'], path: '/robots.txt' },
]

export const UNAUTHENTICATED_BODY = {
  error: 'authentication required',
  code: 'unauthenticated',
} as const

export function isPublicRoute(method: string, pathname: string): boolean {
  return PUBLIC_ROUTES.some((route) => route.path === pathname && route.methods.includes(method))
}

export function isApiPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/')
}

function unauthenticated(c: AppContext, method: string, url: URL): Response {
  if (!isApiPath(url.pathname) && (method === 'GET' || method === 'HEAD')) {
    const next = encodeURIComponent(url.pathname + url.search)
    return c.redirect(`/login?next=${next}`, 302)
  }
  return c.json(UNAUTHENTICATED_BODY, 401)
}

export function gateMiddleware(): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const method = c.req.method.toUpperCase()
    const url = new URL(c.req.url)
    if (isPublicRoute(method, url.pathname)) return next()

    const { deps } = c.var
    const cookieHeader = c.req.header('Cookie')
    const token = readSessionToken(cookieHeader)
    const session =
      token === null
        ? null
        : await resolveSession(deps.db, token, deps.clock.now(), (promise) =>
            c.executionCtx.waitUntil(promise),
          )
    if (session !== null) {
      c.set('user', session.user)
      c.set('sessionId', session.id)
      return next()
    }

    const response = unauthenticated(c, method, url)
    if (hasSessionCookie(cookieHeader)) response.headers.append('Set-Cookie', clearSessionCookie())
    return response
  }
}

export function requireUser(c: AppContext): SessionUser {
  const user = c.var.user
  if (user === null) throw apiError('unauthenticated', UNAUTHENTICATED_BODY.error)
  return user
}

export function actorOf(c: AppContext): AuditActor {
  const user = requireUser(c)
  return { type: 'user', userId: user.id, email: user.email }
}
