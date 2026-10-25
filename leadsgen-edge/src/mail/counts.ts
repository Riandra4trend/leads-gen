import type { TMailCounts } from '../contracts/api'
import type { AppContext, AppHono } from '../contracts/http'
import { methodGuard, ok } from '../lib/http'
import { DAY_MS } from '../lib/time'

export const MAIL_COUNTS_SQL = `SELECT
  (SELECT COUNT(*) FROM inbound_messages WHERE is_read = 0 AND archived_at IS NULL) AS inbox_unread,
  (SELECT COUNT(*) FROM messages WHERE status = 'draft') AS drafts,
  (SELECT COUNT(*) FROM messages WHERE status = 'scheduled') AS scheduled,
  (SELECT COUNT(*) FROM messages WHERE status IN ('queued', 'sending')) AS outbox,
  (SELECT COUNT(*) FROM messages WHERE status = 'failed' AND updated_at > ?1) AS failed`

// The Failed badge only counts the last week, so old failures stop nagging.
export const FAILED_BADGE_WINDOW_MS = 7 * DAY_MS

async function getCounts(c: AppContext): Promise<Response> {
  const { db, clock } = c.var.deps
  const row = await db
    .prepare(MAIL_COUNTS_SQL)
    .bind(clock.now() - FAILED_BADGE_WINDOW_MS)
    .first<TMailCounts>()
  const body: TMailCounts = row ?? {
    inbox_unread: 0,
    drafts: 0,
    scheduled: 0,
    outbox: 0,
    failed: 0,
  }
  return ok(c, body)
}

export function registerCountsRoutes(router: AppHono): void {
  router.get('/api/mail/counts', getCounts)
  methodGuard(router, '/api/mail/counts', ['GET'])
}
