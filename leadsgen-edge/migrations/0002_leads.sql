CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY,
    yc_slug TEXT UNIQUE NOT NULL,
    company_name TEXT NOT NULL,
    website TEXT,
    contact_email TEXT,
    status TEXT NOT NULL CHECK (status IN ('APPLIED', 'SKIPPED', 'FAILED_NO_CONTACT')),
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_applications_status ON applications (status);
CREATE INDEX IF NOT EXISTS idx_applications_applied_at ON applications (applied_at);

CREATE TABLE outreach_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  applicant_name TEXT NOT NULL DEFAULT '' CHECK (length(applicant_name) <= 120),
  applicant_email TEXT NOT NULL DEFAULT '' CHECK (length(applicant_email) <= 254),
  portfolio TEXT CHECK (portfolio IS NULL OR length(portfolio) <= 2048),
  max_highlights INTEGER NOT NULL DEFAULT 3 CHECK (max_highlights BETWEEN 0 AND 20),
  highlights_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(highlights_json) AND json_type(highlights_json) = 'array' AND length(highlights_json) <= 65536),
  template_subject TEXT NOT NULL DEFAULT '' CHECK (length(template_subject) <= 998),
  template_body TEXT NOT NULL DEFAULT '' CHECK (length(template_body) <= 20000),
  daily_limit INTEGER NOT NULL DEFAULT 20 CHECK (daily_limit BETWEEN 0 AND 100),
  min_delay_secs INTEGER NOT NULL DEFAULT 2 CHECK (min_delay_secs BETWEEN 0 AND 3600),
  max_delay_secs INTEGER NOT NULL DEFAULT 5 CHECK (max_delay_secs BETWEEN 0 AND 3600),
  sender_address TEXT NOT NULL DEFAULT ''
    CHECK (sender_address = lower(trim(sender_address)) AND length(sender_address) <= 254),
  sender_name TEXT CHECK (sender_name IS NULL OR length(sender_name) <= 100),
  resume_attachment_id TEXT REFERENCES attachments (id),
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO outreach_profile (id) VALUES (1);

CREATE TABLE yc_batches (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  sort_index INTEGER NOT NULL CHECK (sort_index >= 0)
) WITHOUT ROWID;

CREATE TABLE directory_syncs (
  key TEXT PRIMARY KEY CHECK (key = 'meta' OR key GLOB 'batch:?*'),
  synced_at INTEGER NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0 CHECK (item_count >= 0)
) WITHOUT ROWID;

CREATE TABLE yc_companies (
  batch_slug TEXT NOT NULL,
  source_index INTEGER NOT NULL CHECK (source_index >= 0),
  slug TEXT NOT NULL,
  team_size INTEGER NOT NULL CHECK (team_size BETWEEN 1 AND 4294967295),
  name_lower TEXT NOT NULL,
  industry_haystack TEXT NOT NULL,
  search_text TEXT NOT NULL,
  startup_json TEXT NOT NULL CHECK (json_valid(startup_json)),
  PRIMARY KEY (batch_slug, source_index)
);
CREATE INDEX idx_yc_companies_size ON yc_companies (batch_slug, team_size);
CREATE INDEX idx_yc_companies_slug ON yc_companies (slug);

CREATE TABLE hunt_runs (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('preparing', 'running', 'succeeded', 'failed', 'canceled')),
  active_slot INTEGER UNIQUE CHECK (active_slot IS NULL OR active_slot = 1),
  criteria_json TEXT NOT NULL CHECK (json_valid(criteria_json)),
  dry_run INTEGER NOT NULL CHECK (dry_run IN (0, 1)),
  limit_count INTEGER CHECK (limit_count IS NULL OR limit_count >= 0),
  discovered INTEGER CHECK (discovered IS NULL OR discovered >= 0),
  cursor INTEGER NOT NULL DEFAULT 0 CHECK (cursor >= 0),
  processed INTEGER NOT NULL DEFAULT 0 CHECK (processed >= 0),
  already_processed INTEGER NOT NULL DEFAULT 0 CHECK (already_processed >= 0),
  skipped_no_website INTEGER NOT NULL DEFAULT 0 CHECK (skipped_no_website >= 0),
  no_contact INTEGER NOT NULL DEFAULT 0 CHECK (no_contact >= 0),
  previewed INTEGER NOT NULL DEFAULT 0 CHECK (previewed >= 0),
  applied INTEGER NOT NULL DEFAULT 0 CHECK (applied >= 0),
  send_failed INTEGER NOT NULL DEFAULT 0 CHECK (send_failed >= 0),
  daily_limit_reached INTEGER NOT NULL DEFAULT 0 CHECK (daily_limit_reached IN (0, 1)),
  error TEXT CHECK (error IS NULL OR length(error) <= 2000),
  lease_token TEXT,
  lease_expires_at INTEGER,
  prepare_attempts INTEGER NOT NULL DEFAULT 0 CHECK (prepare_attempts >= 0),
  step_errors INTEGER NOT NULL DEFAULT 0 CHECK (step_errors >= 0),
  last_step_error TEXT CHECK (last_step_error IS NULL OR length(last_step_error) <= 2000),
  created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  updated_at INTEGER NOT NULL,
  CHECK ((status IN ('preparing', 'running')) = (active_slot IS NOT NULL)),
  CHECK (status NOT IN ('failed', 'canceled') OR error IS NOT NULL),
  CHECK ((status IN ('succeeded', 'failed', 'canceled')) = (finished_at IS NOT NULL)),
  CHECK (status <> 'running' OR discovered IS NOT NULL)
);
CREATE INDEX idx_hunt_runs_created ON hunt_runs (created_at);

CREATE TABLE hunt_candidates (
  run_id TEXT NOT NULL REFERENCES hunt_runs (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  slug TEXT NOT NULL,
  company_name TEXT NOT NULL,
  startup_json TEXT NOT NULL CHECK (json_valid(startup_json)),
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'done')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  message_id TEXT,
  contact_json TEXT CHECK (contact_json IS NULL OR json_valid(contact_json)),
  email_json TEXT CHECK (email_json IS NULL OR json_valid(email_json)),
  PRIMARY KEY (run_id, position),
  CHECK (state <> 'sending' OR (message_id IS NOT NULL AND contact_json IS NOT NULL AND email_json IS NOT NULL))
);

CREATE TABLE hunt_events (
  run_id TEXT NOT NULL REFERENCES hunt_runs (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  slug TEXT NOT NULL,
  company_name TEXT NOT NULL,
  outcome_kind TEXT NOT NULL CHECK (outcome_kind IN (
    'already_processed', 'skipped_no_website', 'no_contact', 'previewed', 'applied', 'send_failed'
  )),
  outcome_detail TEXT CHECK (outcome_detail IS NULL OR length(outcome_detail) <= 2000),
  contact_json TEXT CHECK (contact_json IS NULL OR json_valid(contact_json)),
  email_json TEXT CHECK (email_json IS NULL OR json_valid(email_json)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (run_id, position),
  CHECK ((outcome_kind = 'send_failed') = (outcome_detail IS NOT NULL)),
  CHECK (outcome_kind NOT IN ('previewed', 'applied') OR (contact_json IS NOT NULL AND email_json IS NOT NULL)),
  CHECK (outcome_kind NOT IN ('already_processed', 'skipped_no_website', 'no_contact')
         OR (contact_json IS NULL AND email_json IS NULL))
);
