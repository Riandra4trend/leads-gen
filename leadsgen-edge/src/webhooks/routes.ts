import { Hono } from 'hono'
import type { AppBindings, AppContext, AppHono } from '../contracts/http'
import { apiError } from '../lib/errors'
import { BodyTooLargeError, methodGuard, readCappedBytes } from '../lib/http'
import { applyWebhook, webhookPayloadSchema } from './resend-events'
import { verifySvix } from './svix'

export const WEBHOOK_BODY_LIMIT = 256 * 1024

// POST /api/webhooks/resend (DESIGN 9.1): public and CSRF-exempt, so the Svix signature is the only gate.
async function receiveResendWebhook(c: AppContext): Promise<Response> {
  const { deps } = c.var
  const secrets = deps.config.resendWebhookSecrets
  // Fails closed: Resend keeps retrying for about a day.
  if (secrets.length === 0) throw apiError('not_configured', 'webhook not configured')
  let body: Uint8Array
  try {
    body = await readCappedBytes(c.req.raw, WEBHOOK_BODY_LIMIT)
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      throw apiError('payload_too_large', `webhook body exceeds ${WEBHOOK_BODY_LIMIT} bytes`)
    }
    throw error
  }
  const headers = {
    id: c.req.header('svix-id') ?? null,
    timestamp: c.req.header('svix-timestamp') ?? null,
    signature: c.req.header('svix-signature') ?? null,
  }
  const verdict = await verifySvix(headers, body, secrets, Math.floor(deps.clock.now() / 1000))
  if (verdict !== 'ok' || headers.id === null) {
    deps.log.warn('webhook.signature_invalid', {
      svix_id: headers.id?.slice(0, 128),
      reason: verdict,
    })
    throw apiError('validation_failed', 'invalid signature')
  }
  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder().decode(body))
  } catch {
    throw apiError('validation_failed', 'webhook body is not valid JSON')
  }
  const event = webhookPayloadSchema.safeParse(payload)
  if (!event.success) throw apiError('validation_failed', 'webhook body has no event type')
  const status = await applyWebhook(deps, headers.id, event.data)
  deps.log.info('webhook.received', { svix_id: headers.id, type: event.data.type, status })
  if (status === 'unmatched') {
    deps.log.info('webhook.unmatched', { svix_id: headers.id, type: event.data.type })
  }
  return c.json({ ok: true }, 200)
}

export function webhookRouter(): AppHono {
  const router = new Hono<AppBindings>()
  router.post('/api/webhooks/resend', receiveResendWebhook)
  methodGuard(router, '/api/webhooks/resend', ['POST'])
  return router
}
