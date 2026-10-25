import type { AppContext, AppHono } from '../contracts/http'
import { methodGuard, readJson } from '../lib/http'
import { requireUser } from '../security/gate'
import { reviewedSend } from './reviewed-send'
import { legacyHandler, requestMeta } from './route-helpers'
import { sendRequestSchema, startupRequestSchema } from './schemas'
import { skipStartup } from './skip'

async function sendToStartup(c: AppContext): Promise<Response> {
  const input = await readJson(c, sendRequestSchema, { mode: 'legacy' })
  const deps = c.var.deps
  const result = await reviewedSend(deps, c.var.budget, requireUser(c), input, deps.clock.now())
  return c.json(result)
}

async function skip(c: AppContext): Promise<Response> {
  const { startup } = await readJson(c, startupRequestSchema, { mode: 'legacy' })
  await skipStartup(c.var.deps.db, requireUser(c), startup, requestMeta(c))
  return c.json({ status: 'SKIPPED' })
}

export function outreachRoutes(router: AppHono): void {
  router.post('/api/startups/send', legacyHandler(sendToStartup))
  methodGuard(router, '/api/startups/send', ['POST'])
  router.post('/api/startups/skip', legacyHandler(skip))
  methodGuard(router, '/api/startups/skip', ['POST'])
}
