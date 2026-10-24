import { Hono } from 'hono'
import { z } from 'zod'
import type { AppBindings, AppContext, AppHono } from '../contracts/http'
import { auditStatement } from '../lib/audit'
import { apiError } from '../lib/errors'
import { BodyTooLargeError, methodGuard, readCappedBytes, readJson } from '../lib/http'
import { actorOf, requireUser } from '../security/gate'
import { ipKey } from './client-ip'
import {
  clearSessionCookie,
  hasSessionCookie,
  readSessionToken,
  serializeSessionCookie,
} from './cookies'
import { loginPageResponse, type LoginPageError } from './login-page'
import { safeNext } from './next-param'
import { DUMMY_HASH, hashPassword, newPasswordProblem, verifyPassword } from './password'
import { checkAuthRate, recordAuthFailure } from './rate-limit'
import { createSession, resolveSession, revokeOtherSessions, revokeSession } from './sessions'

const LOGIN_BODY_LIMIT = 4096
const MAX_PASSWORD_INPUT = 1024

const USER_BY_EMAIL_SQL =
  'SELECT id, email, name, password_hash, disabled FROM users WHERE email = ?1'
const USER_LAST_LOGIN_SQL = 'UPDATE users SET last_login_at = ?2 WHERE id = ?1'
const USER_PASSWORD_HASH_SQL = 'SELECT password_hash FROM users WHERE id = ?1 AND disabled = 0'
const USER_SET_PASSWORD_SQL =
  'UPDATE users SET password_hash = ?2, password_changed_at = ?3, updated_at = ?3 WHERE id = ?1'

type UserRow = {
  id: string
  email: string
  name: string | null
  password_hash: string
  disabled: number
}

const passwordChangeSchema = z.object({
  current_password: z.string().min(1).max(MAX_PASSWORD_INPUT),
  new_password: z.string().max(4096),
})

function isPlausibleLogin(email: string, password: string): boolean {
  return (
    email.length >= 3 &&
    email.length <= 254 &&
    email.includes('@') &&
    password.length >= 1 &&
    password.length <= MAX_PASSWORD_INPUT
  )
}

async function readLoginForm(request: Request): Promise<URLSearchParams | null> {
  const type = (request.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  const bytes = await readCappedBytes(request, LOGIN_BODY_LIMIT)
  if (type !== 'application/x-www-form-urlencoded') return null
  return new URLSearchParams(new TextDecoder().decode(bytes))
}

async function showLogin(c: AppContext): Promise<Response> {
  const { deps } = c.var
  const next = safeNext(c.req.query('next'), deps.config.appOrigin)
  const cookieHeader = c.req.header('Cookie')
  const token = readSessionToken(cookieHeader)
  if (token !== null) {
    const session = await resolveSession(deps.db, token, deps.clock.now(), (promise) =>
      c.executionCtx.waitUntil(promise),
    )
    if (session !== null) return c.redirect(next, 303)
  }
  const extraHeaders: Record<string, string> = hasSessionCookie(cookieHeader)
    ? { 'Set-Cookie': clearSessionCookie() }
    : {}
  return loginPageResponse(
    200,
    { next, error: null, email: '', retryAfterMinutes: null },
    extraHeaders,
  )
}

async function submitLogin(c: AppContext): Promise<Response> {
  const { deps } = c.var
  const now = deps.clock.now()
  let form: URLSearchParams | null
  try {
    form = await readLoginForm(c.req.raw)
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return c.text('Request body too large', 413)
    }
    throw error
  }

  const next = safeNext(form?.get('next'), deps.config.appOrigin)
  const submittedEmail = (form?.get('email') ?? '').trim()
  const email = submittedEmail.toLowerCase()
  const echoedEmail = submittedEmail.slice(0, 254)
  const password = form?.get('password') ?? ''
  const page = (
    status: 401 | 429,
    error: LoginPageError,
    retryAfterSeconds: number | null = null,
  ): Response =>
    loginPageResponse(
      status,
      {
        next,
        error,
        email: echoedEmail,
        retryAfterMinutes: retryAfterSeconds === null ? null : Math.ceil(retryAfterSeconds / 60),
      },
      retryAfterSeconds === null ? {} : { 'Retry-After': String(retryAfterSeconds) },
    )

  if (form === null || !isPlausibleLogin(email, password)) return page(401, 'invalid_credentials')

  const key = { kind: 'login' as const, email, ipKey: ipKey(c.req.raw), now }
  const rate = await checkAuthRate(deps.db, key)
  if (!rate.allowed) {
    deps.log.warn('auth.rate_limited', { email, ip_key: key.ipKey, reason: 'login' })
    return page(429, 'rate_limited', rate.retryAfterSeconds)
  }

  const user = await deps.db.prepare(USER_BY_EMAIL_SQL).bind(email).first<UserRow>()
  const usable = user !== null && user.disabled === 0
  const verified = await verifyPassword(password, usable ? user.password_hash : DUMMY_HASH)

  if (!usable || !verified) {
    await deps.db.batch([
      recordAuthFailure(deps.db, key),
      auditStatement(deps.db, {
        at: now,
        actor: { type: 'system' },
        action: 'auth.login_failed',
        subjectType: user === null ? undefined : 'user',
        subjectId: user?.id,
        summary: `Failed sign-in for ${email}`,
        ip: c.var.clientIp,
        requestId: c.var.requestId,
      }),
    ])
    deps.log.warn('auth.login_failed', {
      email,
      ip_key: key.ipKey,
      reason: user === null ? 'unknown_user' : usable ? 'bad_password' : 'disabled',
    })
    return page(401, 'invalid_credentials')
  }

  const session = await createSession(deps.db, {
    userId: user.id,
    now,
    ip: c.var.clientIp,
    userAgent: c.req.header('User-Agent') ?? null,
  })
  await deps.db.batch([
    session.statement,
    deps.db.prepare(USER_LAST_LOGIN_SQL).bind(user.id, now),
    auditStatement(deps.db, {
      at: now,
      actor: { type: 'user', userId: user.id, email: user.email },
      action: 'auth.login',
      subjectType: 'user',
      subjectId: user.id,
      summary: `${user.name ?? user.email} signed in`,
      ip: c.var.clientIp,
      requestId: c.var.requestId,
    }),
  ])
  deps.log.info('auth.login', { email, ip_key: key.ipKey, user_id: user.id })
  return new Response(null, {
    status: 303,
    headers: { Location: next, 'Set-Cookie': serializeSessionCookie(session.token) },
  })
}

async function logout(c: AppContext): Promise<Response> {
  await readJson(c, z.object({}), { mode: 'api' })
  const user = requireUser(c)
  const { deps } = c.var
  const sessionId = c.var.sessionId
  const statements: D1PreparedStatement[] = [
    auditStatement(deps.db, {
      at: deps.clock.now(),
      actor: actorOf(c),
      action: 'auth.logout',
      subjectType: 'user',
      subjectId: user.id,
      summary: `${user.name ?? user.email} signed out`,
      ip: c.var.clientIp,
      requestId: c.var.requestId,
    }),
  ]
  if (sessionId !== null) statements.unshift(revokeSession(deps.db, sessionId))
  await deps.db.batch(statements)
  return c.json({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() })
}

async function changePassword(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const { deps } = c.var
  const now = deps.clock.now()
  const key = { kind: 'password_change' as const, email: user.email, ipKey: ipKey(c.req.raw), now }
  const rate = await checkAuthRate(deps.db, key)
  if (!rate.allowed) {
    deps.log.warn('auth.rate_limited', { email: user.email, ip_key: key.ipKey, reason: 'password' })
    throw apiError(
      'rate_limited',
      'Too many password change attempts. Try again later.',
      { retry_after_seconds: rate.retryAfterSeconds },
      { 'Retry-After': String(rate.retryAfterSeconds) },
    )
  }

  const body = await readJson(c, passwordChangeSchema, { mode: 'api' })
  const problem = newPasswordProblem(body.new_password, user.email)
  if (problem !== null) {
    throw apiError('validation_failed', `New password ${problem}`, {
      fields: { new_password: problem },
    })
  }

  const row = await deps.db
    .prepare(USER_PASSWORD_HASH_SQL)
    .bind(user.id)
    .first<{ password_hash: string }>()
  const verified = row !== null && (await verifyPassword(body.current_password, row.password_hash))
  if (!verified) {
    await recordAuthFailure(deps.db, key).run()
    const message = 'Current password is incorrect.'
    throw apiError('invalid_credentials', message, { fields: { current_password: message } })
  }

  const passwordHash = await hashPassword(body.new_password)
  const keepSessionId = c.var.sessionId ?? ''
  const results = await deps.db.batch([
    deps.db.prepare(USER_SET_PASSWORD_SQL).bind(user.id, passwordHash, now),
    revokeOtherSessions(deps.db, user.id, keepSessionId),
    auditStatement(deps.db, {
      at: now,
      actor: actorOf(c),
      action: 'auth.password_changed',
      subjectType: 'user',
      subjectId: user.id,
      summary: `${user.name ?? user.email} changed their password`,
      ip: c.var.clientIp,
      requestId: c.var.requestId,
    }),
  ])
  return c.json({ ok: true, revoked_sessions: results[1]?.meta.changes ?? 0 })
}

export function authRouter(): AppHono {
  const router = new Hono<AppBindings>()
  router.get('/login', showLogin)
  router.post('/login', submitLogin)
  methodGuard(router, '/login', ['GET', 'POST'])
  router.post('/api/auth/logout', logout)
  methodGuard(router, '/api/auth/logout', ['POST'])
  router.post('/api/auth/password', changePassword)
  methodGuard(router, '/api/auth/password', ['POST'])
  return router
}
