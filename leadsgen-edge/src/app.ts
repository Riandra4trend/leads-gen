import { Hono, type ErrorHandler, type MiddlewareHandler } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { clientIp } from './auth/client-ip'
import { authRouter } from './auth/routes'
import type { AppBindings, AppHono } from './contracts/http'
import { createDeps, type DepsOverrides } from './deps'
import { leadsRouter } from './leads/routes'
import { createBudget, REQUEST_LIMITS } from './lib/budget'
import { ApiError, LegacyError } from './lib/errors'
import { mailRouter } from './mail/routes'
import { csrfMiddleware } from './security/csrf'
import { gateMiddleware, isApiPath } from './security/gate'
import { securityHeadersMiddleware, withAssetHeaders } from './security/headers'
import { settingsRouter } from './settings/routes'
import { webhookRouter } from './webhooks/routes'

const NOT_FOUND = { error: 'not found', code: 'not_found' } as const
const METHOD_NOT_ALLOWED = { error: 'method not allowed', code: 'method_not_allowed' } as const
const INTERNAL_ERROR_PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Something went wrong · Leads Gen</title></head>
<body><h1>Something went wrong</h1><p>Reload the page to try again. Request id: %s</p></body>
</html>
`

function requestContext(overrides: DepsOverrides): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const deps = createDeps(c.env, overrides)
    const requestId = c.req.header('cf-ray') ?? deps.ids.newId('req')
    c.set('requestId', requestId)
    c.set('clientIp', clientIp(c.req.raw))
    c.set('deps', { ...deps, log: deps.log.child({ request_id: requestId }) })
    c.set('budget', createBudget(REQUEST_LIMITS, deps.clock))
    c.set('user', null)
    c.set('sessionId', null)
    const startedAt = Date.now()
    await next()
    const pathname = new URL(c.req.url).pathname
    const fields = {
      method: c.req.method,
      route: c.req.routePath,
      status: c.res.status,
      duration_ms: Date.now() - startedAt,
      user_id: c.var.user?.id ?? null,
    }
    const log = c.var.deps.log
    if (isApiPath(pathname) || pathname === '/login') log.info('http.request', fields)
    else log.debug('http.request', fields)
  }
}

export const appErrorHandler: ErrorHandler<AppBindings> = (error, c) => {
  if (error instanceof LegacyError) return c.json({ error: error.message }, error.status)
  if (error instanceof ApiError) return c.json(error.body(), error.status, error.headers)
  if (error instanceof HTTPException && error.status < 500) {
    return c.json({ error: error.message || 'request rejected' }, error.status)
  }
  const requestId = c.var.requestId ?? 'unknown'
  const log = c.var.deps?.log
  log?.error('http.unhandled', { error, path: new URL(c.req.url).pathname })
  if (isApiPath(new URL(c.req.url).pathname)) {
    return c.json(
      { error: 'internal error', code: 'internal', details: { request_id: requestId } },
      500,
    )
  }
  return c.html(INTERNAL_ERROR_PAGE.replace('%s', requestId.replace(/[^A-Za-z0-9_-]/g, '')), 500)
}

export function buildApp(overrides: DepsOverrides = {}): AppHono {
  const app = new Hono<AppBindings>()
  app.use('*', requestContext(overrides))
  app.use('*', securityHeadersMiddleware())
  app.onError(appErrorHandler)
  app.use('*', csrfMiddleware())
  app.use('*', gateMiddleware())

  app.route('/', authRouter())
  app.route('/', webhookRouter())
  app.route('/', settingsRouter())
  app.route('/', leadsRouter())
  app.route('/', mailRouter())

  app.all('/api', (c) => c.json(NOT_FOUND, 404))
  app.all('/api/*', (c) => c.json(NOT_FOUND, 404))
  app.on(['GET', 'HEAD'], '*', async (c) => {
    const response = await c.env.ASSETS.fetch(c.req.raw)
    return withAssetHeaders(response, new URL(c.req.url).pathname)
  })
  app.all('*', (c) => c.json(METHOD_NOT_ALLOWED, 405, { Allow: 'GET, HEAD' }))
  app.notFound((c) => c.json(NOT_FOUND, 404))
  return app
}
