import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { SendHookContext } from '../../src/contracts/mail'
import { leadsSendHooks } from '../../src/leads/send-hooks'
import type { SeededUser } from '../support/auth'
import { countRows, resetDb } from '../support/db'
import { seedApplication, signIn } from './support'

const db = env.DB
const FINALIZED_AT = 1_761_380_000_000
let user: SeededUser

async function sentMessage(id: string, kind: 'outreach' | 'hunt', ycSlug: string) {
  await db
    .prepare(
      `INSERT INTO messages (id, kind, status, from_address, to_json, subject, body_text, yc_slug,
         context_json, provider_id, sent_at, created_at, updated_at)
       VALUES (?1, ?2, 'sent', 'riandradiva@weaveward.com', '["jane@acme.ai"]', 'Hi', 'Body', ?3,
         '{"company_name":"Acme","website":"https://acme.ai"}', 're_1', ?4, ?4, ?4)`,
    )
    .bind(id, kind, ycSlug, FINALIZED_AT)
    .run()
}

function context(overrides: Partial<SendHookContext> = {}): SendHookContext {
  return {
    messageId: 'msg_1',
    kind: 'outreach',
    finalStatus: 'sent',
    now: FINALIZED_AT,
    to: ['jane@acme.ai'],
    fromAddress: 'riandradiva@weaveward.com',
    subject: 'Hi',
    ycSlug: 'acme',
    context: { company_name: 'Acme', website: 'https://acme.ai' },
    campaignId: null,
    campaignRecipientId: null,
    replyToInboundId: null,
    providerId: 're_1',
    failureClass: null,
    lastError: null,
    createdBy: { id: user.id, email: user.email, name: user.name },
    ...overrides,
  }
}

async function run(statements: D1PreparedStatement[]) {
  if (statements.length > 0) await db.batch(statements)
}

beforeEach(async () => {
  await resetDb(db)
  ;({ user } = await signIn(db))
})

describe('outreach and hunt kind hooks', () => {
  it('records APPLIED and audits a sent reviewed outreach message', async () => {
    await sentMessage('msg_1', 'outreach', 'acme')
    await seedApplication(db, 'acme', 'SKIPPED', { name: 'Old name' })
    const before = await db.prepare("SELECT id FROM applications WHERE yc_slug = 'acme'").first()
    await run(leadsSendHooks().outreach.onSent(context(), db))

    const row = await db
      .prepare('SELECT id, company_name, website, contact_email, status FROM applications')
      .first()
    expect(row).toEqual({
      ...before,
      company_name: 'Acme',
      website: 'https://acme.ai',
      contact_email: 'jane@acme.ai',
      status: 'APPLIED',
    })
    const audit = await db
      .prepare(
        "SELECT actor_type, actor_user_id, subject_id, summary FROM audit_log WHERE action = 'outreach.applied'",
      )
      .first()
    expect(audit).toEqual({
      actor_type: 'user',
      actor_user_id: user.id,
      subject_id: 'acme',
      summary: 'Riandra Diva applied to Acme (jane@acme.ai)',
    })
  })

  it('falls back to the email when the sender has no display name', async () => {
    await sentMessage('msg_1', 'outreach', 'acme')
    const createdBy = { id: user.id, email: user.email, name: null }
    await run(leadsSendHooks().outreach.onSent(context({ createdBy }), db))
    const audit = await db
      .prepare("SELECT summary FROM audit_log WHERE action = 'outreach.applied'")
      .first<{ summary: string }>()
    expect(audit?.summary).toBe('riandradiva@weaveward.com applied to Acme (jane@acme.ai)')
  })

  it('changes nothing when the finalize statement lost its lease', async () => {
    await sentMessage('msg_1', 'outreach', 'acme')
    await run(leadsSendHooks().outreach.onSent(context({ now: FINALIZED_AT + 1 }), db))
    await run(leadsSendHooks().outreach.onSent(context({ messageId: 'msg_other' }), db))
    expect(await countRows(db, 'applications')).toBe(0)
    expect(await countRows(db, 'audit_log')).toBe(0)
  })

  it('records hunt sends without a per-message audit row', async () => {
    await sentMessage('msg_1', 'hunt', 'acme')
    await run(leadsSendHooks().hunt.onSent(context({ kind: 'hunt', createdBy: null }), db))
    expect(await countRows(db, 'applications')).toBe(1)
    expect(await countRows(db, 'audit_log')).toBe(0)
  })

  it('does nothing on failure, cancel, or a message without a startup', () => {
    const hooks = leadsSendHooks()
    for (const kind of ['outreach', 'hunt'] as const) {
      expect(hooks[kind].onFailed(context({ finalStatus: 'failed' }), db)).toEqual([])
      expect(hooks[kind].onCanceled(context({ finalStatus: 'canceled' }), db)).toEqual([])
      expect(hooks[kind].onSent(context({ ycSlug: null }), db)).toEqual([])
    }
  })

  it('falls back to the slug when the message has no company context', async () => {
    await sentMessage('msg_1', 'outreach', 'acme')
    await run(leadsSendHooks().outreach.onSent(context({ context: null }), db))
    expect(await db.prepare('SELECT company_name, website FROM applications').first()).toEqual({
      company_name: 'acme',
      website: null,
    })
  })
})
