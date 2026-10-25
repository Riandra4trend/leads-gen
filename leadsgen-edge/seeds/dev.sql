-- Local demo data for wrangler dev: sending identities and campaign templates. Never users: create
-- those with `pnpm seed:user -- --local ...`. Every insert skips rows that already exist, so running
-- `pnpm db:seed:local` again changes nothing. Each statement ends with a semicolon at the end of a line.

INSERT INTO identities (id, address, display_name, signature, is_default, created_at, updated_at)
SELECT 'idn_00000000000000000000DEV001', 'sales@weaveward.com', 'Weaveward Sales',
  'Weaveward Sales' || char(10) || 'https://weaveward.com',
  CASE WHEN EXISTS (SELECT 1 FROM identities WHERE is_default = 1) THEN 0 ELSE 1 END,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM identities WHERE address = 'sales@weaveward.com');

INSERT INTO identities (id, address, display_name, signature, is_default, created_at, updated_at)
SELECT 'idn_00000000000000000000DEV002', 'support@weaveward.com', 'Weaveward Support',
  'Weaveward Support' || char(10) || 'https://weaveward.com', 0,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM identities WHERE address = 'support@weaveward.com');

INSERT INTO identities (id, address, display_name, signature, is_default, created_at, updated_at)
SELECT 'idn_00000000000000000000DEV003', 'partnership@weaveward.com', 'Weaveward Partnerships',
  'Weaveward Partnerships' || char(10) || 'https://weaveward.com', 0,
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM identities WHERE address = 'partnership@weaveward.com');

INSERT INTO templates (id, name, subject, body, created_at, updated_at)
SELECT 'tpl_00000000000000000000DEV001', 'Intro', 'Quick intro from {{sender_name}}',
  'Hi {{first_name}},' || char(10) || char(10) ||
  'I am reaching out from Weaveward because {{company}} looks like a great fit for what we build.' ||
  char(10) || 'Would a 15-minute call next week work for you?' || char(10) || char(10) ||
  '{{sender_name}}' || char(10) || '{{sender_email}}',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM templates WHERE name = 'Intro' COLLATE NOCASE);

INSERT INTO templates (id, name, subject, body, created_at, updated_at)
SELECT 'tpl_00000000000000000000DEV002', 'Follow-up', 'Following up, {{first_name}}',
  'Hi {{first_name}},' || char(10) || char(10) ||
  'Just bringing my last note back to the top of your inbox. Happy to send more details about how' ||
  ' we could help {{company}}.' || char(10) || char(10) || '{{sender_name}}',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM templates WHERE name = 'Follow-up' COLLATE NOCASE);

INSERT INTO templates (id, name, subject, body, created_at, updated_at)
SELECT 'tpl_00000000000000000000DEV003', 'Partnership hello', 'Partnering with {{company}}',
  'Hello {{name}},' || char(10) || char(10) ||
  'We work with teams like {{company}} and think there is room for a partnership. Could we set up' ||
  ' a short call?' || char(10) || char(10) || '{{sender_name}}' || char(10) || '{{sender_email}}',
  CAST(strftime('%s', 'now') AS INTEGER) * 1000, CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE NOT EXISTS (SELECT 1 FROM templates WHERE name = 'Partnership hello' COLLATE NOCASE);
