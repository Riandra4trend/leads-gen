CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE
    CHECK (email = lower(trim(email)) AND length(email) BETWEEN 3 AND 254 AND instr(email, '@') > 1),
  name TEXT CHECK (name IS NULL OR length(name) <= 120),
  password_hash TEXT NOT NULL CHECK (password_hash LIKE 'pbkdf2_sha256$%$%$%'),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
  password_changed_at INTEGER NOT NULL,
  last_login_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY CHECK (length(id) = 64),
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL,
  ip TEXT CHECK (ip IS NULL OR length(ip) <= 64),
  user_agent TEXT CHECK (user_agent IS NULL OR length(user_agent) <= 256),
  CHECK (expires_at <= absolute_expires_at)
);
CREATE INDEX idx_sessions_user ON sessions (user_id);
CREATE INDEX idx_sessions_expires ON sessions (expires_at);

CREATE TABLE auth_failures (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('login', 'password_change')),
  email TEXT NOT NULL CHECK (length(email) <= 254),
  ip_key TEXT NOT NULL CHECK (length(ip_key) <= 64),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_auth_failures_email ON auth_failures (kind, email, created_at);
CREATE INDEX idx_auth_failures_ip ON auth_failures (kind, ip_key, created_at);

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('user', 'system', 'webhook')),
  actor_user_id TEXT REFERENCES users (id) ON DELETE SET NULL,
  actor_email TEXT CHECK (actor_email IS NULL OR length(actor_email) <= 254),
  action TEXT NOT NULL CHECK (action GLOB '[a-z]*.[a-z]*' AND length(action) <= 64),
  subject_type TEXT CHECK (subject_type IS NULL OR subject_type IN (
    'user', 'message', 'inbound', 'campaign', 'template', 'identity', 'suppression',
    'application', 'hunt', 'profile', 'config'
  )),
  subject_id TEXT CHECK (subject_id IS NULL OR length(subject_id) <= 128),
  summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
  detail_json TEXT CHECK (detail_json IS NULL OR (json_valid(detail_json) AND length(detail_json) <= 4096)),
  ip TEXT CHECK (ip IS NULL OR length(ip) <= 64),
  request_id TEXT CHECK (request_id IS NULL OR length(request_id) <= 64)
);
CREATE INDEX idx_audit_at ON audit_log (at);
CREATE INDEX idx_audit_action_at ON audit_log (action, at);
CREATE INDEX idx_audit_subject ON audit_log (subject_type, subject_id);
CREATE INDEX idx_audit_actor_at ON audit_log (actor_user_id, at);

CREATE TABLE app_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  daily_send_cap INTEGER CHECK (daily_send_cap IS NULL OR daily_send_cap BETWEEN 0 AND 100),
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO app_config (id) VALUES (1);

CREATE TABLE daily_counters (
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  name TEXT NOT NULL CHECK (name IN ('kv_writes', 'kv_deletes')),
  value INTEGER NOT NULL DEFAULT 0 CHECK (value >= 0),
  PRIMARY KEY (day, name)
) WITHOUT ROWID;

CREATE TABLE scheduler_leases (
  name TEXT PRIMARY KEY CHECK (name IN ('tick')),
  holder TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE scheduler_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_tick_started_at INTEGER,
  last_tick_finished_at INTEGER,
  last_tick_summary_json TEXT
    CHECK (last_tick_summary_json IS NULL OR (json_valid(last_tick_summary_json) AND length(last_tick_summary_json) <= 8192)),
  consecutive_tick_errors INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_tick_errors >= 0),
  provider_health TEXT NOT NULL DEFAULT 'ok'
    CHECK (provider_health IN ('ok', 'config_error', 'quota_exhausted')),
  provider_detail TEXT CHECK (provider_detail IS NULL OR length(provider_detail) <= 1000),
  mail_paused_until INTEGER,
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO scheduler_state (id) VALUES (1);

CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  kv_key TEXT NOT NULL UNIQUE CHECK (length(kv_key) <= 200),
  purpose TEXT NOT NULL CHECK (purpose IN ('outbound', 'resume', 'inbound')),
  encoding TEXT NOT NULL CHECK (encoding IN ('base64', 'raw')),
  filename TEXT NOT NULL CHECK (length(filename) BETWEEN 1 AND 255),
  content_type TEXT NOT NULL CHECK (length(content_type) BETWEEN 1 AND 127),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 0 AND 26214400),
  created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  CHECK ((purpose = 'inbound') = (encoding = 'raw'))
);
CREATE INDEX idx_attachments_purpose_created ON attachments (purpose, created_at);
