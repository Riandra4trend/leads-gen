import type { TCampaignStatus, TRecipientStatus } from '../../src/contracts/api'
import { NOW } from './helpers'

export type CampaignSeed = {
  id: string
  name?: string
  status?: TCampaignStatus
  from?: string
  fromName?: string | null
  replyTo?: string | null
  subject?: string
  body?: string
  includeOptOut?: boolean
  optOutText?: string
  throttle?: number
  startAt?: number | null
  pausedReason?: 'user' | 'complaint' | 'bounce_rate' | null
  createdBy?: string | null
  version?: number
  lastMaterializedAt?: number | null
  launchedAt?: number | null
}

export async function insertCampaign(db: D1Database, seed: CampaignSeed): Promise<void> {
  const status = seed.status ?? 'running'
  const launched = status !== 'draft' && status !== 'canceled'
  await db
    .prepare(
      `INSERT INTO campaigns (id, name, status, from_address, from_name, reply_to, subject_template, body_template,
         include_opt_out, opt_out_text, throttle_per_minute, start_at, paused_reason, version, created_by,
         created_at, updated_at, launched_at, completed_at, canceled_at, last_materialized_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?16, ?17, ?18, ?19, ?20)`,
    )
    .bind(
      seed.id,
      seed.name ?? 'Launch week',
      status,
      seed.from ?? 'sales@weaveward.com',
      seed.fromName ?? 'Weaveward Sales',
      seed.replyTo ?? null,
      seed.subject ?? 'Hello {{first_name}}',
      seed.body ?? 'Hi {{first_name}}, a note for {{company}}.',
      seed.includeOptOut === false ? 0 : 1,
      seed.optOutText ?? 'Reply "unsubscribe" to opt out.',
      seed.throttle ?? 2,
      seed.startAt ?? (status === 'draft' ? null : NOW - 60_000),
      status === 'paused' ? (seed.pausedReason ?? 'user') : null,
      seed.version ?? 1,
      seed.createdBy ?? null,
      NOW - 3_600_000,
      seed.launchedAt ?? (launched ? NOW - 60_000 : null),
      status === 'completed' ? NOW - 1000 : null,
      status === 'canceled' ? NOW - 1000 : null,
      seed.lastMaterializedAt ?? null,
    )
    .run()
}

export type RecipientSeed = {
  id?: string
  email: string
  name?: string | null
  variables?: Record<string, string>
  status?: TRecipientStatus
  skipReason?: 'suppressed' | 'missing_variables' | null
  messageId?: string | null
}

// Positions follow the array order; `recipients_total` is kept in step with the rows.
export async function insertRecipients(
  db: D1Database,
  campaignId: string,
  rows: readonly RecipientSeed[],
): Promise<string[]> {
  const ids = rows.map((row, index) => row.id ?? `rcp_${campaignId.slice(-4)}_${index + 1}`)
  await db.batch([
    ...rows.map((row, index) =>
      db
        .prepare(
          `INSERT INTO campaign_recipients (id, campaign_id, position, email, name, variables_json, status,
             skip_reason, message_id, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?10)`,
        )
        .bind(
          ids[index],
          campaignId,
          index,
          row.email,
          row.name ?? null,
          JSON.stringify(row.variables ?? {}),
          row.status ?? 'pending',
          row.skipReason ?? (row.status === 'skipped' ? 'suppressed' : null),
          row.messageId ?? null,
          NOW - 3_600_000,
        ),
    ),
    db
      .prepare(
        'UPDATE campaigns SET recipients_total = (SELECT COUNT(*) FROM campaign_recipients WHERE campaign_id = ?1) WHERE id = ?1',
      )
      .bind(campaignId),
  ])
  return ids
}

export type CampaignStateRow = {
  id: string
  name: string
  status: TCampaignStatus
  paused_reason: string | null
  version: number
  recipients_total: number
  start_at: number | null
  launched_at: number | null
  completed_at: number | null
  canceled_at: number | null
  test_sent_at: number | null
  last_materialized_at: number | null
  updated_at: number
}

export async function campaignRow(db: D1Database, id: string): Promise<CampaignStateRow> {
  const row = await db
    .prepare('SELECT * FROM campaigns WHERE id = ?1')
    .bind(id)
    .first<CampaignStateRow>()
  if (row === null) throw new Error(`campaign ${id} not found`)
  return row
}

export type RecipientStateRow = {
  id: string
  position: number
  email: string
  status: TRecipientStatus
  skip_reason: string | null
  message_id: string | null
  last_error: string | null
  variables_json: string
  name: string | null
}

export async function recipientRows(
  db: D1Database,
  campaignId: string,
): Promise<RecipientStateRow[]> {
  const { results } = await db
    .prepare('SELECT * FROM campaign_recipients WHERE campaign_id = ?1 ORDER BY position')
    .bind(campaignId)
    .run<RecipientStateRow>()
  return results
}

export async function campaignMessages(db: D1Database, campaignId: string) {
  const { results } = await db
    .prepare(
      `SELECT id, kind, status, to_json, subject, body_text, headers_json, priority, campaign_recipient_id,
         next_attempt_at, max_attempts, provider_id
       FROM messages WHERE campaign_id = ?1 ORDER BY created_at, id`,
    )
    .bind(campaignId)
    .run<{
      id: string
      kind: string
      status: string
      to_json: string
      subject: string
      body_text: string
      headers_json: string
      priority: number
      campaign_recipient_id: string | null
      next_attempt_at: number | null
      max_attempts: number
      provider_id: string | null
    }>()
  return results
}

const SQL = Symbol('sql')
const REAL = Symbol('real statement')

type Tagged = D1PreparedStatement & { [SQL]: string; [REAL]: D1PreparedStatement }

// A D1 wrapper that runs `beforeBatch` (with the SQL of every statement) before each batch reaches the
// database, so a test can commit a competing change between a module's reads and its write batch.
export function interceptDb(
  inner: D1Database,
  beforeBatch: (sql: string[]) => Promise<void> | void,
): D1Database {
  const wrap = (statement: D1PreparedStatement, sql: string): Tagged =>
    ({
      [SQL]: sql,
      [REAL]: statement,
      bind: (...values: unknown[]) => wrap(statement.bind(...values), sql),
      first: (column?: string) =>
        column === undefined ? statement.first() : statement.first(column),
      run: () => statement.run(),
      all: () => statement.all(),
      raw: (options?: { columnNames?: boolean }) =>
        options?.columnNames ? statement.raw({ columnNames: true }) : statement.raw(),
    }) as unknown as Tagged
  const db = {
    prepare: (query: string) => wrap(inner.prepare(query), query),
    batch: async (statements: D1PreparedStatement[]) => {
      await beforeBatch(statements.map((statement) => (statement as Partial<Tagged>)[SQL] ?? ''))
      return inner.batch(
        statements.map((statement) => (statement as Partial<Tagged>)[REAL] ?? statement),
      )
    },
    exec: (query: string) => inner.exec(query),
    withSession: () => {
      throw new Error('interceptDb does not support sessions')
    },
    dump: () => inner.dump(),
  }
  return db as unknown as D1Database
}
