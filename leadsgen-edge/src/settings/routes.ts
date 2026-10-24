import { Hono } from 'hono'
import { z } from 'zod'
import type { TActivity, TSettings } from '../contracts/api'
import type { AppBindings, AppContext, AppHono } from '../contracts/http'
import { methodGuard, queryUsize, readQuery } from '../lib/http'
import { pageMeta, pageRequest, type Paginated } from '../lib/pagination'
import { isoFromMs } from '../lib/time'
import { readSystemSummary } from '../scheduler/heartbeat'
import { requireUser } from '../security/gate'
import { CAPABILITIES } from './capabilities'

const ACTIVITY_CATEGORIES = ['auth', 'mail', 'inbox', 'campaign', 'outreach', 'settings'] as const
const SUBJECT_TYPES = [
  'user',
  'message',
  'inbound',
  'campaign',
  'template',
  'identity',
  'suppression',
  'application',
  'hunt',
  'profile',
  'config',
] as const

const blankAsAbsent = (value: unknown) => (value === '' ? undefined : value)

const activityQuerySchema = z.object({
  category: z.preprocess(blankAsAbsent, z.enum(ACTIVITY_CATEGORIES).optional()),
  actor_user_id: z.preprocess(blankAsAbsent, z.string().max(128).optional()),
  subject_type: z.preprocess(blankAsAbsent, z.enum(SUBJECT_TYPES).optional()),
  subject_id: z.preprocess(blankAsAbsent, z.string().max(128).optional()),
  page: queryUsize.optional(),
  per_page: queryUsize.optional(),
})

type ActivityRow = {
  id: number
  at: number
  action: string
  actor_type: TActivity['actor_type']
  actor_user_id: string | null
  actor_email: string | null
  subject_type: string | null
  subject_id: string | null
  summary: string
  detail_json: string | null
  user_email: string | null
  user_name: string | null
}

const ROBOTS_TXT = 'User-agent: *\nDisallow: /\n'

function health(c: AppContext): Response {
  return c.json({ status: 'ok' })
}

async function settings(c: AppContext): Promise<Response> {
  const user = requireUser(c)
  const { deps } = c.var
  const now = deps.clock.now()
  const [core, quota, identities, system] = await Promise.all([
    deps.leads.settingsCore(),
    deps.mail.quota(now),
    deps.mail.identities(),
    readSystemSummary(deps.db, now),
  ])
  const body: TSettings = {
    mailer_provider: deps.mailer.providerName,
    mailer_configured: deps.config.mailerConfigured && core.senderSet,
    sender: core.senderDisplay,
    resume_loaded: core.resumeLoaded,
    hunt_running: core.huntRunning,
    capabilities: [...CAPABILITIES],
    user: { id: user.id, email: user.email, name: user.name },
    quota: {
      day: quota.day,
      sent_today: quota.sentToday,
      daily_cap: quota.dailyCap,
      remaining: quota.remaining,
      outreach_sent_today: quota.outreachSentToday,
      outreach_daily_limit: core.outreachDailyLimit,
      resets_at: isoFromMs(quota.resetsAt),
      paused_until: isoFromMs(quota.pausedUntil),
      pause_reason: quota.pauseReason,
    },
    sender_domains: [...deps.config.senderDomains],
    identities,
    system,
  }
  return c.json(body)
}

function parseDetail(json: string | null): Record<string, unknown> | null {
  if (json === null) return null
  try {
    const value: unknown = JSON.parse(json)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function toActivity(row: ActivityRow): TActivity {
  return {
    id: row.id,
    at: isoFromMs(row.at),
    action: row.action,
    category: row.action.split('.')[0],
    summary: row.summary,
    actor_type: row.actor_type,
    actor:
      row.actor_user_id === null
        ? null
        : {
            id: row.actor_user_id,
            email: row.user_email ?? row.actor_email ?? '',
            name: row.user_name,
          },
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    detail: parseDetail(row.detail_json),
  }
}

async function activity(c: AppContext): Promise<Response> {
  const query = readQuery(c, activityQuerySchema, 'api')
  const request = pageRequest(query.page, query.per_page)
  const conditions: string[] = []
  const params: (string | number)[] = []
  if (query.category !== undefined) {
    conditions.push('a.action >= ? AND a.action < ?')
    params.push(`${query.category}.`, `${query.category}/`)
  }
  if (query.actor_user_id !== undefined) {
    conditions.push('a.actor_user_id = ?')
    params.push(query.actor_user_id)
  }
  if (query.subject_type !== undefined) {
    conditions.push('a.subject_type = ?')
    params.push(query.subject_type)
  }
  if (query.subject_id !== undefined) {
    conditions.push('a.subject_id = ?')
    params.push(query.subject_id)
  }
  const where = conditions.length === 0 ? '' : `WHERE ${conditions.join(' AND ')}`
  const db = c.var.deps.db
  const [totalResult, pageResult] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM audit_log a ${where}`).bind(...params),
    db
      .prepare(
        `SELECT a.id, a.at, a.action, a.actor_type, a.actor_user_id, a.actor_email, a.subject_type,
           a.subject_id, a.summary, a.detail_json, u.email AS user_email, u.name AS user_name
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
         ${where}
         ORDER BY a.at DESC, a.id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, request.perPage, request.offset),
  ])
  const total = (totalResult.results[0] as { total: number } | undefined)?.total ?? 0
  const body: Paginated<TActivity> = {
    data: (pageResult.results as ActivityRow[]).map(toActivity),
    pagination: pageMeta(request, total),
  }
  return c.json(body)
}

function robots(c: AppContext): Response {
  return c.text(ROBOTS_TXT)
}

export function settingsRouter(): AppHono {
  const router = new Hono<AppBindings>()
  router.get('/api/health', health)
  methodGuard(router, '/api/health', ['GET'])
  router.get('/api/settings', settings)
  methodGuard(router, '/api/settings', ['GET'])
  router.get('/api/activity', activity)
  methodGuard(router, '/api/activity', ['GET'])
  router.get('/robots.txt', robots)
  methodGuard(router, '/robots.txt', ['GET'])
  return router
}
