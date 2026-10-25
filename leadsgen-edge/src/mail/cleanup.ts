import type { TickContext } from '../contracts/scheduler'
import { kvReserveStatement, KV_DELETE_CEILING } from '../lib/kv-budget'
import { DAY_MS, utcDay } from '../lib/time'

// Mail cleanup (DESIGN 7.11), verbatim from the validated set. Every statement is bounded.
export const CLEANUP_MAIL_WEBHOOKS_SQL = `DELETE FROM webhook_events WHERE svix_id IN
  (SELECT svix_id FROM webhook_events WHERE received_at < ?1 LIMIT 500)`

export const CLEANUP_MAIL_DRAFTS_SQL = `DELETE FROM messages WHERE id IN
  (SELECT id FROM messages WHERE status = 'draft' AND updated_at < ?1 LIMIT 100)`

export const CLEANUP_MAIL_HTML_SQL = `UPDATE inbound_messages SET html_body = NULL, html_omitted = 1 WHERE id IN
  (SELECT id FROM inbound_messages WHERE html_body IS NOT NULL AND received_at < ?1 LIMIT 200)`

export const CLEANUP_MAIL_INBOUND_BLOBS_MARK_SQL = `UPDATE inbound_attachments SET not_stored_reason = 'expired' WHERE attachment_id IN
  (SELECT id FROM attachments WHERE purpose = 'inbound' AND created_at < ?1 LIMIT 200)`

export const CLEANUP_MAIL_INBOUND_BLOBS_SQL = `DELETE FROM attachments WHERE id IN
  (SELECT id FROM attachments WHERE purpose = 'inbound' AND created_at < ?1 LIMIT 200)`

export const CLEANUP_MAIL_INBOUND_ROWS_SQL = `DELETE FROM inbound_messages WHERE id IN
  (SELECT id FROM inbound_messages WHERE received_at < ?1 LIMIT 200)`

export const CLEANUP_MAIL_ORPHANS_SQL = `SELECT a.id, a.kv_key FROM attachments a
WHERE a.purpose IN ('outbound', 'resume') AND a.created_at < ?1
  AND NOT EXISTS (SELECT 1 FROM message_attachments ma WHERE ma.attachment_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM campaign_attachments ca WHERE ca.attachment_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM outreach_profile p WHERE p.resume_attachment_id = a.id)
LIMIT 20`

export const CLEANUP_MAIL_ORPHAN_DELETE_SQL = `DELETE FROM attachments WHERE id = ?1
  AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM campaign_attachments WHERE attachment_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM outreach_profile WHERE resume_attachment_id = ?1)`

export const RETENTION = {
  webhookEvents: 30 * DAY_MS,
  drafts: 90 * DAY_MS,
  inboundHtml: 30 * DAY_MS,
  inboundBlobs: 90 * DAY_MS,
  inboundRows: 365 * DAY_MS,
  orphanAttachments: 7 * DAY_MS,
} as const

// The KV-reservation batch and the row-delete batch.
const ORPHAN_BATCHES = 2

type OrphanRow = { id: string; kv_key: string }

function changes(result: D1Result): number {
  return result.meta.changes ?? 0
}

// mailCleanupStep: one batch for the retention deletes and the orphan scan; orphans are removed only
// within today's KV delete budget, the row first (with its reference check) and the object only after.
export async function runMailCleanup(t: TickContext): Promise<void> {
  const { deps, budget, now } = t
  const { db, files, log } = deps
  const counts = { webhooks: 0, drafts: 0, html: 0, blobs: 0, inbound: 0, orphans: 0 }
  t.summary.steps.mail_cleanup = counts
  if (!budget.take('storage')) return
  const [webhooks, drafts, html, , blobs, inbound, orphans] = await db.batch([
    db.prepare(CLEANUP_MAIL_WEBHOOKS_SQL).bind(now - RETENTION.webhookEvents),
    db.prepare(CLEANUP_MAIL_DRAFTS_SQL).bind(now - RETENTION.drafts),
    db.prepare(CLEANUP_MAIL_HTML_SQL).bind(now - RETENTION.inboundHtml),
    db.prepare(CLEANUP_MAIL_INBOUND_BLOBS_MARK_SQL).bind(now - RETENTION.inboundBlobs),
    db.prepare(CLEANUP_MAIL_INBOUND_BLOBS_SQL).bind(now - RETENTION.inboundBlobs),
    db.prepare(CLEANUP_MAIL_INBOUND_ROWS_SQL).bind(now - RETENTION.inboundRows),
    db.prepare(CLEANUP_MAIL_ORPHANS_SQL).bind(now - RETENTION.orphanAttachments),
  ])
  counts.webhooks = changes(webhooks)
  counts.drafts = changes(drafts)
  counts.html = changes(html)
  counts.blobs = changes(blobs)
  counts.inbound = changes(inbound)

  const candidates = (orphans.results as OrphanRow[]).slice(
    0,
    Math.max(0, budget.left('storage') - ORPHAN_BATCHES),
  )
  if (candidates.length === 0 || !budget.take('storage', ORPHAN_BATCHES)) return
  const day = utcDay(now)
  const slots = await db.batch(
    candidates.map(() => kvReserveStatement(db, day, 'kv_deletes', KV_DELETE_CEILING)),
  )
  const granted = candidates.slice(0, slots.filter((slot) => slot.results.length > 0).length)
  if (granted.length === 0) return
  const removed = await db.batch(
    granted.map((orphan) => db.prepare(CLEANUP_MAIL_ORPHAN_DELETE_SQL).bind(orphan.id)),
  )
  for (const [index, orphan] of granted.entries()) {
    if (changes(removed[index]) === 0 || !budget.take('storage')) continue
    try {
      await files.delete(orphan.kv_key)
      counts.orphans += 1
    } catch (error) {
      // The row is gone, so the object is unreachable; leaking it beats a row that points at nothing.
      log.error('attachment.kv_delete_failed', { attachment_id: orphan.id, error })
    }
  }
}
