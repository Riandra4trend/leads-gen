import { Hono } from 'hono'
import type { AppBindings, AppHono } from '../contracts/http'

export function webhookRouter(): AppHono {
  const router = new Hono<AppBindings>()
  router.post('/api/webhooks/resend', (c) =>
    c.json({ error: 'webhook not configured', code: 'not_configured' }, 503),
  )
  return router
}
