// Claim, reservation, finalize and sweep statements (DESIGN 7.2 to 7.6), verbatim from the validated set.

export const MESSAGE_LEASE_MS = 5 * 60 * 1000

export const CLAIM_DUE_SQL = `UPDATE messages
SET status = 'sending', lease_token = ?1, lease_expires_at = ?2, attempts = attempts + 1, updated_at = ?3
WHERE id IN (
  SELECT m.id FROM messages m
  LEFT JOIN campaigns c ON c.id = m.campaign_id
  WHERE m.status IN ('scheduled', 'queued')
    AND m.next_attempt_at <= ?3
    AND (m.kind <> 'campaign' OR c.status = 'running')
    AND (?5 = 1 OR m.cap_day IS NOT NULL)
  ORDER BY m.priority DESC, m.next_attempt_at, m.id
  LIMIT ?4
)
AND status IN ('scheduled', 'queued')
RETURNING id, kind`

export const CLAIM_INLINE_SQL = `UPDATE messages
SET status = 'sending', lease_token = ?3, lease_expires_at = ?4, attempts = attempts + 1,
    next_attempt_at = ?5, version = version + 1, updated_at = ?5
WHERE id = ?1 AND version = ?2 AND status IN ('draft', 'scheduled')
RETURNING id, version`

export const REVERT_INLINE_CLAIM_SQL = `UPDATE messages
SET status = ?3, lease_token = NULL, lease_expires_at = NULL, attempts = attempts - 1,
    next_attempt_at = CASE WHEN ?3 = 'scheduled' THEN scheduled_at ELSE NULL END, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2 AND cap_day IS NULL`

export const RESERVE_QUOTA_SQL = `UPDATE messages
SET cap_day = ?3,
    quota_cost = json_array_length(to_json) + json_array_length(cc_json) + json_array_length(bcc_json),
    idem_first_used_at = COALESCE(idem_first_used_at, ?4), updated_at = ?4
WHERE id = ?1 AND lease_token = ?2 AND status = 'sending' AND cap_day IS NULL
  AND (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?3)
        + json_array_length(to_json) + json_array_length(cc_json) + json_array_length(bcc_json)
      <= (SELECT COALESCE(daily_send_cap, ?5) FROM app_config WHERE id = 1)
  AND (kind NOT IN ('outreach', 'hunt')
       OR (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?3 AND kind IN ('outreach', 'hunt'))
            + json_array_length(to_json) + json_array_length(cc_json) + json_array_length(bcc_json)
          <= (SELECT daily_limit FROM outreach_profile WHERE id = 1))`

export const MARK_ATTEMPT_SQL = `UPDATE messages SET idem_first_used_at = COALESCE(idem_first_used_at, ?3)
WHERE id = ?1 AND lease_token = ?2 AND cap_day IS NOT NULL`

// load_claimed plus the creator's name, so hook summaries can say who sent it (5.10).
export const LOAD_CLAIMED_SQL = `SELECT m.*, u.email AS created_by_email, u.name AS created_by_name
FROM messages m LEFT JOIN users u ON u.id = m.created_by
WHERE m.id = ?1 AND m.lease_token = ?2`

export const LOAD_ATTACHMENTS_SQL = `SELECT a.id, a.kv_key, a.encoding, a.filename, a.content_type, a.size_bytes, ma.position
FROM message_attachments ma JOIN attachments a ON a.id = ma.attachment_id
WHERE ma.message_id = ?1
ORDER BY ma.position`

export const SUPPRESSED_FOR_MESSAGE_SQL = `WITH recipients(address) AS (
  SELECT r.value FROM messages m, json_each(m.to_json) r WHERE m.id = ?1
  UNION SELECT r.value FROM messages m, json_each(m.cc_json) r WHERE m.id = ?1
  UNION SELECT r.value FROM messages m, json_each(m.bcc_json) r WHERE m.id = ?1
)
SELECT s.address FROM suppressions s
WHERE s.address IN (SELECT address FROM recipients)
   OR s.address IN (SELECT substr(address, instr(address, '@')) FROM recipients)`

export const LOAD_PAUSE_SQL = `SELECT mail_paused_until, provider_health FROM scheduler_state WHERE id = 1`

export const FINALIZE_SENT_SQL = `UPDATE messages
SET status = 'sent', provider_id = ?3, sent_at = ?4, lease_token = NULL, lease_expires_at = NULL,
    next_attempt_at = NULL, failure_class = NULL, error_code = NULL, last_error = NULL,
    version = version + 1, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2`

export const FINALIZE_REQUEUE_SQL = `UPDATE messages
SET status = 'queued', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = ?3,
    attempts = attempts - ?4,
    idem_generation = idem_generation + ?5,
    idem_first_used_at = CASE WHEN ?5 = 1 THEN NULL ELSE idem_first_used_at END,
    cap_day = CASE WHEN ?6 = 1 THEN NULL ELSE cap_day END,
    failure_class = ?7, error_code = ?8, last_error = ?9, updated_at = ?10
WHERE id = ?1 AND lease_token = ?2`

export const FINALIZE_FAILED_SQL = `UPDATE messages
SET status = 'failed', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = NULL,
    failed_at = ?3, idem_generation = idem_generation + ?4,
    cap_day = CASE WHEN ?5 = 1 THEN NULL ELSE cap_day END,
    failure_class = ?6, error_code = ?7, last_error = ?8, version = version + 1, updated_at = ?3
WHERE id = ?1 AND lease_token = ?2`

export const SWEEP_EXPIRED_LEASES_SQL = `UPDATE messages
SET status = 'queued', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = ?1,
    failure_class = 'unknown', error_code = 'lease_expired',
    last_error = 'The previous attempt did not finish; it will be retried with the same idempotency key.',
    updated_at = ?1
WHERE status = 'sending' AND lease_expires_at < ?1`

export const OUTREACH_CREATE_CLAIMED_SQL = `INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to, to_json, subject,
  body_text, yc_slug, hunt_run_id, context_json, attempts, max_attempts, idem_generation,
  idem_first_used_at, lease_token, lease_expires_at, quota_cost, cap_day, created_by, created_at, updated_at)
SELECT ?1, ?2, 'sending', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, 4, 1, ?13, ?14, ?15, 1, ?16, ?17, ?13, ?13
WHERE (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?16) + 1
      <= (SELECT COALESCE(daily_send_cap, ?18) FROM app_config WHERE id = 1)
  AND (SELECT COALESCE(SUM(quota_cost), 0) FROM messages
       WHERE cap_day = ?16 AND kind IN ('outreach', 'hunt')) + 1
      <= (SELECT daily_limit FROM outreach_profile WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM messages WHERE yc_slug = ?10 AND kind IN ('outreach', 'hunt')
                  AND status IN ('scheduled', 'queued', 'sending'))`

export const OUTREACH_ATTACH_RESUME_SQL = `INSERT INTO message_attachments (message_id, attachment_id, position)
SELECT ?1, ?2, 0 WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?1)`

export const OUTREACH_CREATED_STATUS_SQL = `SELECT status FROM messages WHERE id = ?1`

// Not a design statement: tells apart why outreach_create_claimed inserted nothing.
export const OUTREACH_BLOCKERS_SQL = `SELECT
  EXISTS (SELECT 1 FROM messages WHERE yc_slug = ?1 AND kind IN ('outreach', 'hunt')
          AND status IN ('scheduled', 'queued', 'sending')) AS in_progress,
  (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?2) AS sent_today,
  (SELECT COALESCE(daily_send_cap, ?3) FROM app_config WHERE id = 1) AS daily_cap`

export const MESSAGE_STATE_SQL = `SELECT status, failure_class, last_error, provider_id, next_attempt_at
FROM messages WHERE id = ?1`

export const ATTACHMENT_CREATED_AT_SQL = `SELECT created_at FROM attachments WHERE id = ?1`

export type ClaimedRow = { id: string; kind: string }

export function claimDue(
  db: D1Database,
  params: { leaseToken: string; now: number; limit: number; capOpen: boolean },
): Promise<D1Result<ClaimedRow>> {
  return db
    .prepare(CLAIM_DUE_SQL)
    .bind(
      params.leaseToken,
      params.now + MESSAGE_LEASE_MS,
      params.now,
      params.limit,
      params.capOpen ? 1 : 0,
    )
    .run<ClaimedRow>()
}

export function claimInlineStatement(
  db: D1Database,
  params: { id: string; version: number; leaseToken: string; now: number },
): D1PreparedStatement {
  return db
    .prepare(CLAIM_INLINE_SQL)
    .bind(params.id, params.version, params.leaseToken, params.now + MESSAGE_LEASE_MS, params.now)
}

export function revertInlineClaimStatement(
  db: D1Database,
  params: { id: string; leaseToken: string; status: 'draft' | 'scheduled'; now: number },
): D1PreparedStatement {
  return db
    .prepare(REVERT_INLINE_CLAIM_SQL)
    .bind(params.id, params.leaseToken, params.status, params.now)
}

export function sweepExpiredLeasesStatement(db: D1Database, now: number): D1PreparedStatement {
  return db.prepare(SWEEP_EXPIRED_LEASES_SQL).bind(now)
}

export function finalizeSentStatement(
  db: D1Database,
  params: { id: string; leaseToken: string; providerId: string; now: number },
): D1PreparedStatement {
  return db
    .prepare(FINALIZE_SENT_SQL)
    .bind(params.id, params.leaseToken, params.providerId, params.now)
}

export type RequeueParams = {
  id: string
  leaseToken: string
  nextAttemptAt: number
  // True when no provider call counted against max_attempts (pre-checks, rate limits, quota).
  uncounted: boolean
  bumpGeneration: boolean
  release: boolean
  failureClass: string | null
  errorCode: string | null
  lastError: string | null
  now: number
}

export function finalizeRequeueStatement(db: D1Database, p: RequeueParams): D1PreparedStatement {
  return db
    .prepare(FINALIZE_REQUEUE_SQL)
    .bind(
      p.id,
      p.leaseToken,
      p.nextAttemptAt,
      p.uncounted ? 1 : 0,
      p.bumpGeneration ? 1 : 0,
      p.release ? 1 : 0,
      p.failureClass,
      p.errorCode,
      p.lastError,
      p.now,
    )
}

export type FailParams = {
  id: string
  leaseToken: string
  now: number
  bumpGeneration: boolean
  release: boolean
  failureClass: string
  errorCode: string
  lastError: string
}

export function finalizeFailedStatement(db: D1Database, p: FailParams): D1PreparedStatement {
  return db
    .prepare(FINALIZE_FAILED_SQL)
    .bind(
      p.id,
      p.leaseToken,
      p.now,
      p.bumpGeneration ? 1 : 0,
      p.release ? 1 : 0,
      p.failureClass,
      p.errorCode,
      p.lastError,
    )
}
