CREATE TABLE identities (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL UNIQUE
    CHECK (address = lower(trim(address)) AND length(address) <= 254 AND instr(address, '@') > 1),
  display_name TEXT CHECK (display_name IS NULL OR length(display_name) <= 100),
  signature TEXT NOT NULL DEFAULT '' CHECK (length(signature) <= 2000),
  is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_identities_default ON identities (is_default) WHERE is_default = 1;

CREATE TABLE templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  subject TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 998),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 100000),
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX ux_templates_name ON templates (name COLLATE NOCASE);
CREATE INDEX idx_templates_updated ON templates (updated_at);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 120),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'scheduled', 'running', 'paused', 'completed', 'canceled')),
  from_address TEXT NOT NULL DEFAULT '' CHECK (from_address = lower(trim(from_address)) AND length(from_address) <= 254),
  from_name TEXT CHECK (from_name IS NULL OR length(from_name) <= 100),
  reply_to TEXT CHECK (reply_to IS NULL OR length(reply_to) <= 254),
  subject_template TEXT NOT NULL DEFAULT '' CHECK (length(subject_template) <= 998),
  body_template TEXT NOT NULL DEFAULT '' CHECK (length(body_template) <= 100000),
  include_opt_out INTEGER NOT NULL DEFAULT 1 CHECK (include_opt_out IN (0, 1)),
  opt_out_text TEXT NOT NULL
    DEFAULT 'If you would rather not hear from me again, just reply "unsubscribe".'
    CHECK (length(opt_out_text) <= 500),
  throttle_per_minute INTEGER NOT NULL DEFAULT 2 CHECK (throttle_per_minute BETWEEN 1 AND 5),
  start_at INTEGER,
  recipients_total INTEGER NOT NULL DEFAULT 0 CHECK (recipients_total BETWEEN 0 AND 500),
  paused_reason TEXT CHECK (paused_reason IS NULL OR paused_reason IN ('user', 'complaint', 'bounce_rate')),
  test_sent_at INTEGER,
  last_materialized_at INTEGER,
  last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 1000),
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  launched_at INTEGER,
  completed_at INTEGER,
  canceled_at INTEGER,
  CHECK (status <> 'scheduled' OR start_at IS NOT NULL),
  CHECK ((status = 'paused') = (paused_reason IS NOT NULL)),
  CHECK (status <> 'completed' OR completed_at IS NOT NULL),
  CHECK (status <> 'canceled' OR canceled_at IS NOT NULL),
  CHECK (status IN ('draft', 'canceled') OR launched_at IS NOT NULL)
);
CREATE INDEX idx_campaigns_status_start ON campaigns (status, start_at);
CREATE INDEX idx_campaigns_created ON campaigns (created_at);

CREATE TABLE campaign_attachments (
  campaign_id TEXT NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL REFERENCES attachments (id),
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (campaign_id, attachment_id)
) WITHOUT ROWID;
CREATE INDEX idx_campaign_attachments_attachment ON campaign_attachments (attachment_id);

CREATE TABLE inbound_messages (
  id TEXT PRIMARY KEY,
  received_at INTEGER NOT NULL,
  envelope_from TEXT NOT NULL CHECK (length(envelope_from) <= 512),
  envelope_to TEXT NOT NULL CHECK (envelope_to = lower(envelope_to) AND length(envelope_to) <= 254),
  from_address TEXT CHECK (from_address IS NULL OR length(from_address) <= 320),
  from_name TEXT CHECK (from_name IS NULL OR length(from_name) <= 200),
  reply_to TEXT CHECK (reply_to IS NULL OR length(reply_to) <= 320),
  to_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(to_json) AND json_type(to_json) = 'array' AND length(to_json) <= 8192),
  cc_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(cc_json) AND json_type(cc_json) = 'array' AND length(cc_json) <= 8192),
  subject TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 998),
  date_header TEXT CHECK (date_header IS NULL OR length(date_header) <= 128),
  message_id_header TEXT CHECK (message_id_header IS NULL OR length(message_id_header) <= 998),
  in_reply_to TEXT CHECK (in_reply_to IS NULL OR length(in_reply_to) <= 998),
  references_json TEXT NOT NULL DEFAULT '[]'
    CHECK (json_valid(references_json) AND json_type(references_json) = 'array' AND length(references_json) <= 16384),
  thread_key TEXT NOT NULL CHECK (length(thread_key) <= 998),
  auth_results TEXT CHECK (auth_results IS NULL OR length(auth_results) <= 2048),
  text_body TEXT CHECK (text_body IS NULL OR length(text_body) <= 65536),
  html_body TEXT CHECK (html_body IS NULL OR length(html_body) <= 262144),
  text_truncated INTEGER NOT NULL DEFAULT 0 CHECK (text_truncated IN (0, 1)),
  html_omitted INTEGER NOT NULL DEFAULT 0 CHECK (html_omitted IN (0, 1)),
  raw_size INTEGER NOT NULL CHECK (raw_size >= 0),
  parse_status TEXT NOT NULL CHECK (parse_status IN ('pending', 'parsed', 'headers_only', 'failed')),
  parse_error TEXT CHECK (parse_error IS NULL OR length(parse_error) <= 500),
  forward_status TEXT NOT NULL
    CHECK (forward_status IN ('pending', 'forwarded', 'failed', 'not_configured', 'not_forwardable')),
  forward_error TEXT CHECK (forward_error IS NULL OR length(forward_error) <= 500),
  attachment_count INTEGER NOT NULL DEFAULT 0 CHECK (attachment_count >= 0),
  linked_message_id TEXT,
  is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
  read_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  archived_at INTEGER,
  replied_at INTEGER
);
CREATE UNIQUE INDEX ux_inbound_dedupe ON inbound_messages (message_id_header, envelope_to)
  WHERE message_id_header IS NOT NULL;
CREATE INDEX idx_inbound_list ON inbound_messages (archived_at, received_at);
CREATE INDEX idx_inbound_unread ON inbound_messages (is_read, archived_at, received_at);
CREATE INDEX idx_inbound_to ON inbound_messages (envelope_to, received_at);
CREATE INDEX idx_inbound_thread ON inbound_messages (thread_key, received_at);
CREATE INDEX idx_inbound_in_reply_to ON inbound_messages (in_reply_to) WHERE in_reply_to IS NOT NULL;

CREATE TABLE inbound_attachments (
  inbound_id TEXT NOT NULL REFERENCES inbound_messages (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  content_type TEXT NOT NULL CHECK (length(content_type) BETWEEN 1 AND 127),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  content_id TEXT CHECK (content_id IS NULL OR length(content_id) <= 255),
  disposition TEXT NOT NULL DEFAULT 'attachment' CHECK (disposition IN ('attachment', 'inline')),
  attachment_id TEXT REFERENCES attachments (id) ON DELETE SET NULL,
  not_stored_reason TEXT CHECK (not_stored_reason IS NULL OR not_stored_reason IN (
    'too_large', 'count_limit', 'kv_budget', 'kv_error', 'expired'
  )),
  PRIMARY KEY (inbound_id, position)
) WITHOUT ROWID;
CREATE INDEX idx_inbound_attachments_attachment ON inbound_attachments (attachment_id)
  WHERE attachment_id IS NOT NULL;

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('compose', 'reply', 'campaign', 'test', 'outreach', 'hunt')),
  status TEXT NOT NULL
    CHECK (status IN ('draft', 'scheduled', 'queued', 'sending', 'sent', 'failed', 'canceled')),
  priority INTEGER NOT NULL DEFAULT 50 CHECK (priority BETWEEN 0 AND 100),
  from_address TEXT NOT NULL DEFAULT ''
    CHECK (from_address = lower(trim(from_address)) AND length(from_address) <= 254),
  from_name TEXT CHECK (from_name IS NULL OR length(from_name) <= 100),
  reply_to TEXT CHECK (reply_to IS NULL OR length(reply_to) <= 254),
  to_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(to_json) AND json_type(to_json) = 'array'),
  cc_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cc_json) AND json_type(cc_json) = 'array'),
  bcc_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(bcc_json) AND json_type(bcc_json) = 'array'),
  subject TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 998),
  body_text TEXT NOT NULL DEFAULT '' CHECK (length(body_text) <= 200000),
  headers_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(headers_json) AND json_type(headers_json) = 'object' AND length(headers_json) <= 8192),
  thread_key TEXT,
  reply_to_inbound_id TEXT REFERENCES inbound_messages (id) ON DELETE SET NULL,
  campaign_id TEXT REFERENCES campaigns (id) ON DELETE SET NULL,
  campaign_recipient_id TEXT,
  yc_slug TEXT,
  hunt_run_id TEXT,
  context_json TEXT CHECK (context_json IS NULL OR (json_valid(context_json) AND length(context_json) <= 4096)),
  scheduled_at INTEGER,
  next_attempt_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 6 CHECK (max_attempts BETWEEN 1 AND 40),
  idem_generation INTEGER NOT NULL DEFAULT 1 CHECK (idem_generation >= 1),
  idem_first_used_at INTEGER,
  lease_token TEXT,
  lease_expires_at INTEGER,
  quota_cost INTEGER NOT NULL DEFAULT 0 CHECK (quota_cost BETWEEN 0 AND 50),
  cap_day TEXT CHECK (cap_day IS NULL OR cap_day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  provider_id TEXT,
  provider_message_id TEXT,
  delivery_status TEXT CHECK (delivery_status IS NULL OR delivery_status IN (
    'delayed', 'delivered', 'bounced', 'complained', 'failed', 'suppressed'
  )),
  delivery_detail TEXT CHECK (delivery_detail IS NULL OR length(delivery_detail) <= 1000),
  delivery_updated_at INTEGER,
  failure_class TEXT CHECK (failure_class IS NULL OR failure_class IN (
    'invalid', 'config', 'quota', 'rate_limited', 'conflict', 'unknown', 'suppressed', 'expired'
  )),
  error_code TEXT CHECK (error_code IS NULL OR length(error_code) <= 64),
  last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 2000),
  sent_at INTEGER,
  failed_at INTEGER,
  canceled_at INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((status = 'sending') = (lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)),
  CHECK (status NOT IN ('scheduled', 'queued') OR next_attempt_at IS NOT NULL),
  CHECK (status <> 'scheduled' OR scheduled_at IS NOT NULL),
  CHECK (status <> 'sent' OR (provider_id IS NOT NULL AND sent_at IS NOT NULL)),
  CHECK (status <> 'failed' OR (failure_class IS NOT NULL AND failed_at IS NOT NULL)),
  CHECK (status <> 'canceled' OR canceled_at IS NOT NULL),
  CHECK (status <> 'draft' OR cap_day IS NULL),
  CHECK (cap_day IS NULL OR quota_cost > 0),
  CHECK (kind NOT IN ('outreach', 'hunt') OR yc_slug IS NOT NULL),
  CHECK (kind <> 'campaign' OR (campaign_id IS NOT NULL AND campaign_recipient_id IS NOT NULL))
);
CREATE INDEX idx_messages_dispatch ON messages (status, next_attempt_at) WHERE status IN ('scheduled', 'queued');
CREATE INDEX idx_messages_lease ON messages (lease_expires_at) WHERE status = 'sending';
CREATE INDEX idx_messages_cap_day ON messages (cap_day, kind) WHERE cap_day IS NOT NULL;
CREATE INDEX idx_messages_box ON messages (status, updated_at);
CREATE INDEX idx_messages_campaign ON messages (campaign_id, status) WHERE campaign_id IS NOT NULL;
CREATE UNIQUE INDEX ux_messages_campaign_recipient ON messages (campaign_recipient_id)
  WHERE campaign_recipient_id IS NOT NULL AND status <> 'canceled';
CREATE INDEX idx_messages_slug ON messages (yc_slug, status) WHERE yc_slug IS NOT NULL;
CREATE INDEX idx_messages_hunt ON messages (hunt_run_id) WHERE hunt_run_id IS NOT NULL;
CREATE INDEX idx_messages_thread ON messages (thread_key) WHERE thread_key IS NOT NULL;
CREATE INDEX idx_messages_provider ON messages (provider_id) WHERE provider_id IS NOT NULL;
CREATE INDEX idx_messages_provider_message ON messages (provider_message_id)
  WHERE provider_message_id IS NOT NULL;

CREATE TABLE message_attachments (
  message_id TEXT NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  attachment_id TEXT NOT NULL REFERENCES attachments (id),
  position INTEGER NOT NULL CHECK (position >= 0),
  PRIMARY KEY (message_id, attachment_id)
) WITHOUT ROWID;
CREATE INDEX idx_message_attachments_attachment ON message_attachments (attachment_id);

CREATE TABLE campaign_recipients (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  email TEXT NOT NULL CHECK (email = lower(trim(email)) AND length(email) <= 254 AND instr(email, '@') > 1),
  name TEXT CHECK (name IS NULL OR length(name) <= 200),
  variables_json TEXT NOT NULL DEFAULT '{}'
    CHECK (json_valid(variables_json) AND json_type(variables_json) = 'object' AND length(variables_json) <= 8192),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'queued', 'sent', 'failed', 'skipped', 'canceled')),
  skip_reason TEXT CHECK (skip_reason IS NULL OR skip_reason IN ('suppressed', 'missing_variables')),
  message_id TEXT REFERENCES messages (id) ON DELETE SET NULL,
  last_error TEXT CHECK (last_error IS NULL OR length(last_error) <= 1000),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (campaign_id, email),
  UNIQUE (campaign_id, position),
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)),
  CHECK (status NOT IN ('queued', 'sent', 'failed') OR message_id IS NOT NULL)
);
CREATE INDEX idx_recipients_campaign_status ON campaign_recipients (campaign_id, status, position);

CREATE TABLE suppressions (
  address TEXT PRIMARY KEY
    CHECK (address = lower(trim(address)) AND length(address) BETWEEN 3 AND 254 AND instr(address, '@') > 0),
  reason TEXT NOT NULL CHECK (reason IN ('manual', 'bounce', 'complaint', 'provider')),
  detail TEXT CHECK (detail IS NULL OR length(detail) <= 500),
  source_message_id TEXT,
  created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_suppressions_created ON suppressions (created_at);

CREATE TABLE webhook_events (
  svix_id TEXT PRIMARY KEY CHECK (length(svix_id) BETWEEN 1 AND 128),
  type TEXT NOT NULL CHECK (length(type) <= 64),
  provider_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('processed', 'ignored', 'unmatched')),
  received_at INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX idx_webhook_events_received ON webhook_events (received_at);
