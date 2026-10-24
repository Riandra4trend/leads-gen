-- stmt: tick_lease_acquire
INSERT INTO scheduler_leases (name, holder, acquired_at, expires_at) VALUES ('tick', ?1, ?2, ?3)
ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, acquired_at = excluded.acquired_at,
  expires_at = excluded.expires_at
WHERE scheduler_leases.expires_at < excluded.acquired_at
RETURNING holder;

-- stmt: tick_lease_release
UPDATE scheduler_leases SET expires_at = 0 WHERE name = 'tick' AND holder = ?1;

-- stmt: auth_rate_check
SELECT
  (SELECT COUNT(*) FROM auth_failures WHERE kind = ?1 AND email = ?2 AND created_at > ?4) AS email_failures,
  (SELECT COUNT(*) FROM auth_failures WHERE kind = ?1 AND ip_key = ?3 AND created_at > ?4) AS ip_failures,
  (SELECT MIN(created_at) FROM auth_failures WHERE kind = ?1 AND email = ?2 AND created_at > ?4) AS oldest;

-- stmt: auth_failure_insert
INSERT INTO auth_failures (kind, email, ip_key, created_at) VALUES (?1, ?2, ?3, ?4);

-- stmt: session_resolve
SELECT s.id, s.user_id, s.last_seen_at, s.expires_at, s.absolute_expires_at, u.email, u.name
FROM sessions s JOIN users u ON u.id = s.user_id
WHERE s.id = ?1 AND u.disabled = 0;

-- stmt: session_touch
UPDATE sessions SET last_seen_at = ?2, expires_at = MIN(?2 + ?3, absolute_expires_at) WHERE id = ?1;

-- stmt: kv_reserve
INSERT INTO daily_counters (day, name, value) VALUES (?1, ?2, 1)
ON CONFLICT (day, name) DO UPDATE SET value = value + 1 WHERE daily_counters.value < ?3
RETURNING value;

-- stmt: quota_usage
SELECT kind, COALESCE(SUM(quota_cost), 0) AS used FROM messages WHERE cap_day = ?1 GROUP BY kind;

-- stmt: quota_cap
SELECT COALESCE(daily_send_cap, ?1) AS daily_cap, daily_send_cap, version FROM app_config WHERE id = 1;

-- stmt: claim_due
UPDATE messages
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
RETURNING id, kind;

-- stmt: claim_inline
UPDATE messages
SET status = 'sending', lease_token = ?3, lease_expires_at = ?4, attempts = attempts + 1,
    next_attempt_at = ?5, version = version + 1, updated_at = ?5
WHERE id = ?1 AND version = ?2 AND status IN ('draft', 'scheduled')
RETURNING id, version;

-- stmt: revert_inline_claim
UPDATE messages
SET status = ?3, lease_token = NULL, lease_expires_at = NULL, attempts = attempts - 1,
    next_attempt_at = CASE WHEN ?3 = 'scheduled' THEN scheduled_at ELSE NULL END, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2 AND cap_day IS NULL;

-- stmt: reserve_quota
UPDATE messages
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
          <= (SELECT daily_limit FROM outreach_profile WHERE id = 1));

-- stmt: mark_attempt
UPDATE messages SET idem_first_used_at = COALESCE(idem_first_used_at, ?3)
WHERE id = ?1 AND lease_token = ?2 AND cap_day IS NOT NULL;

-- stmt: load_claimed
SELECT m.*, u.email AS created_by_email
FROM messages m LEFT JOIN users u ON u.id = m.created_by
WHERE m.id = ?1 AND m.lease_token = ?2;

-- stmt: load_attachments
SELECT a.id, a.kv_key, a.encoding, a.filename, a.content_type, a.size_bytes, ma.position
FROM message_attachments ma JOIN attachments a ON a.id = ma.attachment_id
WHERE ma.message_id = ?1
ORDER BY ma.position;

-- stmt: suppressed_among
SELECT address FROM suppressions
WHERE address IN (SELECT value FROM json_each(?1)) OR address IN (SELECT value FROM json_each(?2));

-- stmt: finalize_sent
UPDATE messages
SET status = 'sent', provider_id = ?3, sent_at = ?4, lease_token = NULL, lease_expires_at = NULL,
    next_attempt_at = NULL, failure_class = NULL, error_code = NULL, last_error = NULL,
    version = version + 1, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2;

-- stmt: finalize_requeue
UPDATE messages
SET status = 'queued', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = ?3,
    attempts = attempts - ?4,
    idem_generation = idem_generation + ?5,
    idem_first_used_at = CASE WHEN ?5 = 1 THEN NULL ELSE idem_first_used_at END,
    cap_day = CASE WHEN ?6 = 1 THEN NULL ELSE cap_day END,
    failure_class = ?7, error_code = ?8, last_error = ?9, updated_at = ?10
WHERE id = ?1 AND lease_token = ?2;

-- stmt: finalize_failed
UPDATE messages
SET status = 'failed', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = NULL,
    failed_at = ?3, idem_generation = idem_generation + ?4,
    cap_day = CASE WHEN ?5 = 1 THEN NULL ELSE cap_day END,
    failure_class = ?6, error_code = ?7, last_error = ?8, version = version + 1, updated_at = ?3
WHERE id = ?1 AND lease_token = ?2;

-- stmt: hook_recipient_sent
UPDATE campaign_recipients SET status = 'sent', last_error = NULL, updated_at = ?3
WHERE id = ?2 AND status = 'queued'
  AND EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'sent' AND updated_at = ?3);

-- stmt: hook_outreach_applied
INSERT INTO applications (yc_slug, company_name, website, contact_email, status)
SELECT ?2, ?3, ?4, ?5, 'APPLIED'
WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?1 AND status = 'sent' AND updated_at = ?6)
ON CONFLICT (yc_slug) DO UPDATE SET company_name = excluded.company_name, website = excluded.website,
  contact_email = excluded.contact_email, status = excluded.status, applied_at = CURRENT_TIMESTAMP;

-- stmt: sweep_expired_leases
UPDATE messages
SET status = 'queued', lease_token = NULL, lease_expires_at = NULL, next_attempt_at = ?1,
    failure_class = 'unknown', error_code = 'lease_expired',
    last_error = 'The previous attempt did not finish; it will be retried with the same idempotency key.',
    updated_at = ?1
WHERE status = 'sending' AND lease_expires_at < ?1;

-- stmt: outreach_create_claimed
INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to, to_json, subject,
  body_text, yc_slug, hunt_run_id, context_json, attempts, max_attempts, idem_generation,
  idem_first_used_at, lease_token, lease_expires_at, quota_cost, cap_day, created_by, created_at, updated_at)
SELECT ?1, ?2, 'sending', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 1, 4, 1, ?13, ?14, ?15, 1, ?16, ?17, ?13, ?13
WHERE (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?16) + 1
      <= (SELECT COALESCE(daily_send_cap, ?18) FROM app_config WHERE id = 1)
  AND (SELECT COALESCE(SUM(quota_cost), 0) FROM messages
       WHERE cap_day = ?16 AND kind IN ('outreach', 'hunt')) + 1
      <= (SELECT daily_limit FROM outreach_profile WHERE id = 1)
  AND NOT EXISTS (SELECT 1 FROM messages WHERE yc_slug = ?10 AND kind IN ('outreach', 'hunt')
                  AND status IN ('scheduled', 'queued', 'sending'));

-- stmt: outreach_attach_resume
INSERT INTO message_attachments (message_id, attachment_id, position)
SELECT ?1, ?2, 0 WHERE EXISTS (SELECT 1 FROM messages WHERE id = ?1);

-- stmt: outreach_created_status
SELECT status FROM messages WHERE id = ?1;

-- stmt: hunt_start
INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, limit_count, created_by,
  created_at, updated_at)
VALUES (?1, 'preparing', 1, ?2, ?3, ?4, ?5, ?6, ?6);

-- stmt: hunt_claim_lease
UPDATE hunt_runs SET lease_token = ?1, lease_expires_at = ?2, updated_at = ?3
WHERE active_slot = 1 AND (lease_expires_at IS NULL OR lease_expires_at < ?3)
RETURNING *;

-- stmt: hunt_insert_candidates
INSERT INTO hunt_candidates (run_id, position, slug, company_name, startup_json)
VALUES (?1, ?2, ?3, ?4, ?5), (?1, ?6, ?7, ?8, ?9);

-- stmt: hunt_mark_running
UPDATE hunt_runs
SET status = 'running', discovered = ?3, started_at = ?4, cursor = 0, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2 AND status = 'preparing';

-- stmt: hunt_candidate_attempt
UPDATE hunt_candidates SET attempts = attempts + 1
WHERE run_id = ?1 AND position = ?3 AND state = 'pending'
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3);

-- stmt: hunt_candidate_claim
UPDATE hunt_candidates SET state = 'sending', message_id = ?4, contact_json = ?5, email_json = ?6
WHERE run_id = ?1 AND position = ?3 AND state = 'pending'
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3);

-- stmt: hunt_candidate_revert
UPDATE hunt_candidates SET state = 'pending', message_id = NULL, contact_json = NULL, email_json = NULL
WHERE run_id = ?1 AND position = ?3 AND state = 'sending'
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3);

-- stmt: hunt_commit_advance
UPDATE hunt_runs
SET cursor = cursor + 1,
    already_processed = already_processed + (?4 = 'already_processed'),
    skipped_no_website = skipped_no_website + (?4 = 'skipped_no_website'),
    no_contact = no_contact + (?4 = 'no_contact'),
    previewed = previewed + (?4 = 'previewed'),
    applied = applied + (?4 = 'applied'),
    send_failed = send_failed + (?4 = 'send_failed'),
    processed = processed + (?4 <> 'already_processed'),
    step_errors = 0, updated_at = ?5
WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3;

-- stmt: hunt_commit_event
INSERT INTO hunt_events (run_id, position, slug, company_name, outcome_kind, outcome_detail,
  contact_json, email_json, created_at)
SELECT ?1, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
WHERE EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3 + 1)
ON CONFLICT (run_id, position) DO NOTHING;

-- stmt: hunt_commit_candidate
UPDATE hunt_candidates SET state = 'done'
WHERE run_id = ?1 AND position = ?3
  AND EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3 + 1);

-- stmt: hunt_commit_application
INSERT INTO applications (yc_slug, company_name, website, contact_email, status)
SELECT ?4, ?5, ?6, NULL, ?7
WHERE EXISTS (SELECT 1 FROM hunt_runs WHERE id = ?1 AND lease_token = ?2 AND cursor = ?3 + 1)
ON CONFLICT (yc_slug) DO UPDATE SET company_name = excluded.company_name, website = excluded.website,
  contact_email = excluded.contact_email, status = excluded.status, applied_at = CURRENT_TIMESTAMP;

-- stmt: hunt_step_error
UPDATE hunt_runs SET step_errors = step_errors + 1, last_step_error = ?3, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2;

-- stmt: hunt_release_lease
UPDATE hunt_runs SET lease_token = NULL, lease_expires_at = NULL WHERE id = ?1 AND lease_token = ?2;

-- stmt: hunt_finish
UPDATE hunt_runs
SET status = ?3, active_slot = NULL, finished_at = ?4, error = ?5, daily_limit_reached = ?6,
    lease_token = NULL, lease_expires_at = NULL, updated_at = ?4
WHERE id = ?1 AND lease_token = ?2;

-- stmt: hunt_cancel
UPDATE hunt_runs
SET status = 'canceled', active_slot = NULL, finished_at = ?1, error = 'hunt canceled',
    lease_token = NULL, lease_expires_at = NULL, updated_at = ?1
WHERE active_slot = 1
RETURNING id;

-- stmt: applications_upsert
INSERT INTO applications (yc_slug, company_name, website, contact_email, status) VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (yc_slug) DO UPDATE SET company_name = excluded.company_name, website = excluded.website,
  contact_email = excluded.contact_email, status = excluded.status, applied_at = CURRENT_TIMESTAMP;

-- stmt: applications_count_applied_today
SELECT COUNT(*) AS n FROM applications WHERE status = 'APPLIED' AND date(applied_at) = ?1;

-- stmt: applications_reset
DELETE FROM applications
WHERE (?1 IS NULL OR yc_slug = ?1)
  AND NOT EXISTS (SELECT 1 FROM hunt_runs WHERE active_slot = 1);

-- stmt: campaign_launch
UPDATE campaigns
SET status = CASE WHEN ?3 > ?4 THEN 'scheduled' ELSE 'running' END,
    start_at = ?3, launched_at = ?4, version = version + 1, updated_at = ?4
WHERE id = ?1 AND status = 'draft' AND version = ?2 AND recipients_total > 0;

-- stmt: campaign_activate_due
UPDATE campaigns SET status = 'running', updated_at = ?1
WHERE status = 'scheduled' AND start_at <= ?1
RETURNING id;

-- stmt: campaign_pause
UPDATE campaigns SET status = 'paused', paused_reason = ?2, version = version + 1, updated_at = ?3
WHERE id = ?1 AND status IN ('running', 'scheduled');

-- stmt: campaign_resume
UPDATE campaigns
SET status = CASE WHEN start_at > ?2 THEN 'scheduled' ELSE 'running' END,
    paused_reason = NULL, version = version + 1, updated_at = ?2
WHERE id = ?1 AND status = 'paused';

-- stmt: campaign_complete
UPDATE campaigns SET status = 'completed', completed_at = ?2, updated_at = ?2
WHERE id = ?1 AND status = 'running'
  AND NOT EXISTS (SELECT 1 FROM campaign_recipients WHERE campaign_id = ?1 AND status IN ('pending', 'queued'))
  AND NOT EXISTS (SELECT 1 FROM messages WHERE campaign_id = ?1 AND kind = 'campaign'
                  AND status IN ('scheduled', 'queued', 'sending'));

-- stmt: campaign_cancel_campaign
UPDATE campaigns SET status = 'canceled', paused_reason = NULL, canceled_at = ?2, version = version + 1,
  updated_at = ?2
WHERE id = ?1 AND status IN ('draft', 'scheduled', 'running', 'paused');

-- stmt: campaign_cancel_pending
UPDATE campaign_recipients SET status = 'canceled', updated_at = ?2
WHERE campaign_id = ?1 AND status = 'pending'
  AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'canceled' AND canceled_at = ?2);

-- stmt: campaign_cancel_messages
UPDATE messages SET status = 'canceled', canceled_at = ?2, next_attempt_at = NULL, updated_at = ?2
WHERE campaign_id = ?1 AND kind = 'campaign' AND status IN ('scheduled', 'queued')
  AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'canceled' AND canceled_at = ?2);

-- stmt: campaign_cancel_queued
UPDATE campaign_recipients SET status = 'canceled', updated_at = ?2
WHERE campaign_id = ?1 AND status = 'queued'
  AND message_id IN (SELECT id FROM messages WHERE campaign_id = ?1 AND status = 'canceled')
  AND EXISTS (SELECT 1 FROM campaigns WHERE id = ?1 AND status = 'canceled' AND canceled_at = ?2);

-- stmt: campaign_materialize_message
INSERT INTO messages (id, kind, status, priority, from_address, from_name, reply_to, to_json, subject,
  body_text, headers_json, campaign_id, campaign_recipient_id, next_attempt_at, max_attempts, created_by,
  created_at, updated_at)
SELECT ?1, 'campaign', 'queued', 10, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 6, ?12, ?11, ?11
WHERE EXISTS (SELECT 1 FROM campaigns WHERE id = ?9 AND status = 'running')
  AND EXISTS (SELECT 1 FROM campaign_recipients WHERE id = ?10 AND status = 'pending');

-- stmt: campaign_materialize_attachments
INSERT INTO message_attachments (message_id, attachment_id, position)
SELECT ?1, attachment_id, position FROM campaign_attachments
WHERE campaign_id = ?2 AND EXISTS (SELECT 1 FROM messages WHERE id = ?1);

-- stmt: campaign_materialize_recipient
UPDATE campaign_recipients SET status = 'queued', message_id = ?2, updated_at = ?3
WHERE id = ?1 AND status = 'pending' AND EXISTS (SELECT 1 FROM messages WHERE id = ?2);

-- stmt: campaign_skip_recipient
UPDATE campaign_recipients SET status = 'skipped', skip_reason = ?2, updated_at = ?3
WHERE id = ?1 AND status = 'pending';

-- stmt: inbound_insert_headers
INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, from_address, from_name,
  reply_to, to_json, cc_json, subject, date_header, message_id_header, in_reply_to, references_json,
  thread_key, auth_results, raw_size, parse_status, forward_status)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, 'pending')
ON CONFLICT DO NOTHING;

-- stmt: webhook_event_insert
INSERT INTO webhook_events (svix_id, type, provider_id, status, received_at) VALUES (?1, ?2, ?3, ?4, ?5);

-- stmt: webhook_delivery_update
UPDATE messages
SET delivery_status = ?2, delivery_detail = ?3, delivery_updated_at = ?4,
    provider_message_id = COALESCE(provider_message_id, ?5), updated_at = ?4
WHERE provider_id = ?1
  AND (CASE COALESCE(delivery_status, '')
         WHEN '' THEN 0 WHEN 'delayed' THEN 1 WHEN 'delivered' THEN 2 WHEN 'complained' THEN 4 ELSE 3 END) <= ?6;

-- stmt: webhook_message_id
UPDATE messages SET provider_message_id = COALESCE(provider_message_id, ?2) WHERE provider_id = ?1;

-- stmt: suppression_insert
INSERT INTO suppressions (address, reason, detail, source_message_id, created_by, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6)
ON CONFLICT (address) DO NOTHING;

-- stmt: explore_totals
SELECT COUNT(*) AS batch_total, COUNT(a.status) AS tracked
FROM yc_companies c LEFT JOIN applications a ON a.yc_slug = c.slug
WHERE c.batch_slug = ?1 AND c.team_size BETWEEN ?2 AND ?3 AND instr(c.industry_haystack, ?4) > 0;

-- stmt: explore_visible_total
SELECT COUNT(*) AS total
FROM yc_companies c LEFT JOIN applications a ON a.yc_slug = c.slug
WHERE c.batch_slug = ?1 AND c.team_size BETWEEN ?2 AND ?3
  AND (?4 = 0 OR a.status IS NULL) AND (?5 IS NULL OR instr(c.search_text, ?5) > 0);

-- stmt: explore_page
SELECT c.startup_json, a.status
FROM yc_companies c LEFT JOIN applications a ON a.yc_slug = c.slug
WHERE c.batch_slug = ?1 AND c.team_size BETWEEN ?2 AND ?3
  AND (?4 = 0 OR a.status IS NULL) AND (?5 IS NULL OR instr(c.search_text, ?5) > 0)
ORDER BY c.name_lower DESC, c.source_index
LIMIT ?6 OFFSET ?7;

-- stmt: cleanup_core
DELETE FROM sessions WHERE id IN
  (SELECT id FROM sessions WHERE expires_at < ?1 OR absolute_expires_at < ?1 LIMIT 200);

-- stmt: cleanup_core_failures
DELETE FROM auth_failures WHERE id IN (SELECT id FROM auth_failures WHERE created_at < ?1 LIMIT 1000);

-- stmt: cleanup_core_audit
DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE at < ?1 LIMIT 500);

-- stmt: cleanup_core_counters
DELETE FROM daily_counters WHERE day < ?1;

-- stmt: cleanup_mail_webhooks
DELETE FROM webhook_events WHERE svix_id IN
  (SELECT svix_id FROM webhook_events WHERE received_at < ?1 LIMIT 500);

-- stmt: cleanup_mail_drafts
DELETE FROM messages WHERE id IN
  (SELECT id FROM messages WHERE status = 'draft' AND updated_at < ?1 LIMIT 100);

-- stmt: cleanup_mail_html
UPDATE inbound_messages SET html_body = NULL, html_omitted = 1 WHERE id IN
  (SELECT id FROM inbound_messages WHERE html_body IS NOT NULL AND received_at < ?1 LIMIT 200);

-- stmt: cleanup_mail_inbound_blobs_mark
UPDATE inbound_attachments SET not_stored_reason = 'expired' WHERE attachment_id IN
  (SELECT id FROM attachments WHERE purpose = 'inbound' AND created_at < ?1 LIMIT 200);

-- stmt: cleanup_mail_inbound_blobs
DELETE FROM attachments WHERE id IN
  (SELECT id FROM attachments WHERE purpose = 'inbound' AND created_at < ?1 LIMIT 200);

-- stmt: cleanup_mail_inbound_rows
DELETE FROM inbound_messages WHERE id IN
  (SELECT id FROM inbound_messages WHERE received_at < ?1 LIMIT 200);

-- stmt: cleanup_mail_orphans
SELECT a.id, a.kv_key FROM attachments a
WHERE a.purpose IN ('outbound', 'resume') AND a.created_at < ?1
  AND NOT EXISTS (SELECT 1 FROM message_attachments ma WHERE ma.attachment_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM campaign_attachments ca WHERE ca.attachment_id = a.id)
  AND NOT EXISTS (SELECT 1 FROM outreach_profile p WHERE p.resume_attachment_id = a.id)
LIMIT 20;

-- stmt: cleanup_mail_orphan_delete
DELETE FROM attachments WHERE id = ?1
  AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE attachment_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM campaign_attachments WHERE attachment_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM outreach_profile WHERE resume_attachment_id = ?1);

-- stmt: cleanup_leads_runs
DELETE FROM hunt_runs WHERE active_slot IS NULL AND id NOT IN
  (SELECT id FROM hunt_runs ORDER BY created_at DESC LIMIT 20);

-- stmt: cleanup_leads_directory
DELETE FROM yc_companies WHERE batch_slug IN
  (SELECT substr(key, 7) FROM directory_syncs WHERE key GLOB 'batch:?*' AND synced_at < ?1);

-- stmt: cleanup_leads_syncs
DELETE FROM directory_syncs WHERE key GLOB 'batch:?*' AND synced_at < ?1;

-- stmt: load_pause
SELECT mail_paused_until, provider_health FROM scheduler_state WHERE id = 1;

-- stmt: suppressed_for_message
WITH recipients(address) AS (
  SELECT r.value FROM messages m, json_each(m.to_json) r WHERE m.id = ?1
  UNION SELECT r.value FROM messages m, json_each(m.cc_json) r WHERE m.id = ?1
  UNION SELECT r.value FROM messages m, json_each(m.bcc_json) r WHERE m.id = ?1
)
SELECT s.address FROM suppressions s
WHERE s.address IN (SELECT address FROM recipients)
   OR s.address IN (SELECT substr(address, instr(address, '@')) FROM recipients);

-- stmt: provider_health_update
UPDATE scheduler_state SET provider_health = ?1, provider_detail = ?2, mail_paused_until = ?3, updated_at = ?4
WHERE id = 1;

-- stmt: heartbeat_start
UPDATE scheduler_state SET last_tick_started_at = ?1, updated_at = ?1 WHERE id = 1;

-- stmt: heartbeat_finish
UPDATE scheduler_state
SET last_tick_finished_at = ?1, last_tick_summary_json = ?2,
    consecutive_tick_errors = CASE WHEN ?3 > 0 THEN consecutive_tick_errors + 1 ELSE 0 END, updated_at = ?1
WHERE id = 1;

-- stmt: unreserved_due_cost
SELECT COALESCE(SUM(json_array_length(to_json) + json_array_length(cc_json) + json_array_length(bcc_json)), 0) AS cost
FROM messages WHERE status IN ('scheduled', 'queued') AND next_attempt_at <= ?1 AND cap_day IS NULL;

-- stmt: campaigns_running
SELECT c.id, c.from_address, c.from_name, c.reply_to, c.subject_template, c.body_template, c.include_opt_out,
       c.opt_out_text, c.throttle_per_minute, c.created_by,
       (SELECT COUNT(*) FROM messages m WHERE m.campaign_id = c.id AND m.kind = 'campaign'
          AND m.status IN ('queued', 'sending')) AS in_flight
FROM campaigns c
WHERE c.status = 'running'
ORDER BY c.last_materialized_at IS NOT NULL, c.last_materialized_at, c.launched_at
LIMIT 3;

-- stmt: campaign_pending_recipients
SELECT id, email, name, variables_json FROM campaign_recipients
WHERE campaign_id = ?1 AND status = 'pending'
ORDER BY position
LIMIT ?2;

-- stmt: campaign_mark_materialized
UPDATE campaigns SET last_materialized_at = ?2 WHERE id = ?1;

-- stmt: campaign_bounce_stats
SELECT COUNT(*) AS accepted, COALESCE(SUM(delivery_status = 'bounced'), 0) AS bounced
FROM messages WHERE campaign_id = ?1 AND kind = 'campaign' AND status = 'sent';

-- stmt: campaign_missing_count
SELECT COUNT(*) AS missing FROM campaign_recipients
WHERE campaign_id = ?1 AND status = 'pending'
  AND trim(COALESCE(json_extract(variables_json, '$.' || ?2), '')) = '';

-- stmt: campaign_skip_missing
UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'missing_variables', updated_at = ?3
WHERE campaign_id = ?1 AND status = 'pending'
  AND trim(COALESCE(json_extract(variables_json, '$.' || ?2), '')) = '';

-- stmt: hunt_prepare_attempt
UPDATE hunt_runs SET prepare_attempts = prepare_attempts + 1, updated_at = ?3
WHERE id = ?1 AND lease_token = ?2 AND status = 'preparing';

-- stmt: hunt_window
SELECT position, slug, company_name, startup_json, state, attempts, message_id, contact_json, email_json
FROM hunt_candidates WHERE run_id = ?1 AND position >= ?2 ORDER BY position LIMIT 50;

-- stmt: hunt_existing
SELECT yc_slug FROM applications WHERE yc_slug IN (SELECT value FROM json_each(?1));

-- stmt: hunt_remaining
SELECT
  (SELECT COUNT(*) FROM applications WHERE status = 'APPLIED' AND date(applied_at) = ?1) AS applied_today,
  (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?1) AS sent_today,
  (SELECT COALESCE(SUM(quota_cost), 0) FROM messages WHERE cap_day = ?1 AND kind IN ('outreach', 'hunt'))
    AS outreach_today,
  (SELECT COALESCE(daily_send_cap, ?2) FROM app_config WHERE id = 1) AS daily_cap,
  (SELECT daily_limit FROM outreach_profile WHERE id = 1) AS daily_limit,
  (SELECT mail_paused_until FROM scheduler_state WHERE id = 1) AS mail_paused_until;

-- stmt: hunt_latest
SELECT * FROM hunt_runs ORDER BY active_slot IS NULL, created_at DESC LIMIT 1;

-- stmt: hunt_events_for_run
SELECT position, slug, company_name, outcome_kind, outcome_detail, contact_json, email_json
FROM hunt_events WHERE run_id = ?1 ORDER BY position;

-- stmt: mail_counts
SELECT
  (SELECT COUNT(*) FROM inbound_messages WHERE is_read = 0 AND archived_at IS NULL) AS inbox_unread,
  (SELECT COUNT(*) FROM messages WHERE status = 'draft') AS drafts,
  (SELECT COUNT(*) FROM messages WHERE status = 'scheduled') AS scheduled,
  (SELECT COUNT(*) FROM messages WHERE status IN ('queued', 'sending')) AS outbox,
  (SELECT COUNT(*) FROM messages WHERE status = 'failed' AND updated_at > ?1) AS failed;
