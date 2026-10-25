import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type {
  TCampaign,
  TCampaignPreview,
  TCampaignRecipient,
  TCampaignSummary,
  TRecipientUploadResult,
  TSendResult,
} from '../../src/contracts/api'
import type { Paginated } from '../../src/lib/pagination'
import { seedUser } from '../support/auth'
import { resetDb } from '../support/db'
import { fakeMailer, rejected } from '../support/fake-mailer'
import { testEnv } from '../support/worker'
import { apiClient, type ApiClient } from './api'
import {
  campaignMessages,
  campaignRow,
  insertCampaign,
  insertRecipients,
  interceptDb,
  recipientRows,
} from './campaign-helpers'
import {
  auditActions,
  claimForTest,
  insertAttachment,
  insertMessage,
  messageRow,
  NOW,
  requestBudget,
  runMailTick,
  sentToday,
  setCap,
  TODAY,
} from './helpers'

const db = env.DB
const BUILT_INS = ['email', 'name', 'first_name', 'last_name', 'sender_name', 'sender_email']

async function suppress(address: string): Promise<void> {
  await db
    .prepare("INSERT INTO suppressions (address, reason, created_at) VALUES (?1, 'manual', ?2)")
    .bind(address, NOW)
    .run()
}

describe('campaign drafts (6.2.11)', () => {
  let api: ApiClient

  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('creates a draft with the schema defaults and an audit row', async () => {
    const response = await api.send('POST', '/api/mail/campaigns', { name: '  Launch week  ' })
    expect(response.status).toBe(201)
    const campaign = response.body as unknown as TCampaign
    expect(campaign).toMatchObject({
      name: 'Launch week',
      status: 'draft',
      from_address: '',
      include_opt_out: true,
      opt_out_text: 'If you would rather not hear from me again, just reply "unsubscribe".',
      throttle_per_minute: 2,
      version: 1,
      attachments: [],
      variables: BUILT_INS,
      start_at: null,
      launched_at: null,
      paused_reason: null,
      created_by: { id: api.user.id, email: api.user.email, name: 'Riandra Diva' },
      estimate: { remaining: 0, remaining_cap_today: 50, days_needed: 0 },
    })
    expect(campaign.id).toMatch(/^cmp_/)
    expect(campaign.counts.total).toBe(0)
    expect(await auditActions(db)).toEqual(['campaign.created'])
  })

  it('validates content fields and attachments on save', async () => {
    const blank = await api.send('POST', '/api/mail/campaigns', { name: '   ' })
    expect(blank.status).toBe(400)
    const replyTo = await api.send('POST', '/api/mail/campaigns', {
      name: 'x',
      reply_to: 'not an address',
    })
    expect(replyTo.body).toMatchObject({
      code: 'validation_failed',
      details: { fields: { reply_to: 'must be a valid email address' } },
    })
    const fromName = await api.send('POST', '/api/mail/campaigns', {
      name: 'x',
      from_name: 'n'.repeat(101),
    })
    expect(fromName.status).toBe(400)
    const missing = await api.send('POST', '/api/mail/campaigns', {
      name: 'x',
      attachment_ids: ['att_missing'],
    })
    expect(missing.body).toMatchObject({
      details: { fields: { 'attachment_ids.0': 'attachment not found' } },
    })
    const tooMany = await api.send('POST', '/api/mail/campaigns', {
      name: 'x',
      attachment_ids: ['a', 'b', 'c', 'd'],
    })
    expect(tooMany.status).toBe(400)
    await insertAttachment(db, env.FILES, { id: 'att_big1', sizeBytes: 6 * 1024 * 1024 })
    await insertAttachment(db, env.FILES, { id: 'att_big2', sizeBytes: 5 * 1024 * 1024 })
    const tooLarge = await api.send('POST', '/api/mail/campaigns', {
      name: 'x',
      attachment_ids: ['att_big1', 'att_big2'],
    })
    expect(tooLarge.body).toMatchObject({
      details: { fields: { attachment_ids: 'attachments may total at most 10 MiB' } },
    })
  })

  it('updates only the fields present, under version CAS, and only while a draft', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_one' })
    await insertAttachment(db, env.FILES, { id: 'att_two' })
    const created = (
      await api.send('POST', '/api/mail/campaigns', {
        name: 'Launch',
        attachment_ids: ['att_one'],
      })
    ).body as unknown as TCampaign
    const updated = await api.send('PUT', `/api/mail/campaigns/${created.id}`, {
      version: 1,
      from_address: ' Sales@Weaveward.com ',
      from_name: 'Sales <team>',
      reply_to: 'Replies <Replies@Weaveward.com>',
      subject_template: 'Hi {{first_name}}',
      body_template: 'About {{company}}',
      throttle_per_minute: 5,
      include_opt_out: false,
      attachment_ids: ['att_two', 'att_one'],
    })
    expect(updated.status).toBe(200)
    expect(updated.body).toMatchObject({
      name: 'Launch',
      from_address: 'sales@weaveward.com',
      from_name: 'Sales team',
      reply_to: 'replies@weaveward.com',
      throttle_per_minute: 5,
      include_opt_out: false,
      version: 2,
      variables: [...BUILT_INS, 'company'],
    })
    expect((updated.body as unknown as TCampaign).attachments.map((a) => a.id)).toEqual([
      'att_two',
      'att_one',
    ])

    const stale = await api.send('PUT', `/api/mail/campaigns/${created.id}`, {
      version: 1,
      name: 'Stale',
      attachment_ids: [],
    })
    expect(stale.body).toMatchObject({ code: 'version_conflict', details: { current_version: 2 } })
    expect((await api.get(`/api/mail/campaigns/${created.id}`)).body).toMatchObject({
      name: 'Launch',
      attachments: [{ id: 'att_two' }, { id: 'att_one' }],
    })

    await db.prepare("UPDATE campaigns SET status = 'canceled', canceled_at = 1").run()
    const notDraft = await api.send('PUT', `/api/mail/campaigns/${created.id}`, {
      version: 2,
      name: 'Late',
    })
    expect(notDraft.body).toMatchObject({ code: 'invalid_state', details: { status: 'canceled' } })
    expect((await api.send('PUT', '/api/mail/campaigns/cmp_missing', { version: 1 })).status).toBe(
      404,
    )
  })

  it('deletes drafts with their recipients and refuses launched campaigns', async () => {
    await insertCampaign(db, { id: 'cmp_draft', status: 'draft' })
    await insertRecipients(db, 'cmp_draft', [{ email: 'a@acme.ai' }])
    await insertCampaign(db, { id: 'cmp_live', status: 'running' })
    expect((await api.send('DELETE', '/api/mail/campaigns/cmp_draft')).status).toBe(204)
    expect(await recipientRows(db, 'cmp_draft')).toEqual([])
    const live = await api.send('DELETE', '/api/mail/campaigns/cmp_live')
    expect(live.body).toMatchObject({ code: 'invalid_state', details: { status: 'running' } })
    expect((await api.send('DELETE', '/api/mail/campaigns/cmp_missing')).status).toBe(404)
  })

  it('lists campaigns with per-page counts, filters and sorting', async () => {
    await insertCampaign(db, { id: 'cmp_a', name: 'Alpha', status: 'running' })
    await insertCampaign(db, { id: 'cmp_b', name: 'beta', status: 'draft' })
    await insertMessage(db, {
      id: 'msg_a1',
      kind: 'campaign',
      status: 'sent',
      providerId: 're_1',
      sentAt: NOW,
      campaignId: 'cmp_a',
      campaignRecipientId: 'rcp_a_1',
    })
    await db.prepare("UPDATE messages SET delivery_status = 'delivered' WHERE id = 'msg_a1'").run()
    await insertRecipients(db, 'cmp_a', [
      { id: 'rcp_a_1', email: 'a@acme.ai', status: 'sent', messageId: 'msg_a1' },
      { email: 'b@acme.ai' },
      { email: 'c@acme.ai', status: 'skipped' },
    ])
    const all = (await api.get('/api/mail/campaigns?sort=name&order=asc'))
      .body as unknown as Paginated<TCampaignSummary>
    expect(all.data.map((campaign) => campaign.name)).toEqual(['Alpha', 'beta'])
    expect(all.data[0].counts).toEqual({
      total: 3,
      pending: 1,
      queued: 0,
      sent: 1,
      failed: 0,
      skipped: 1,
      canceled: 0,
      delivered: 1,
      bounced: 0,
      complained: 0,
    })
    expect(all.pagination).toEqual({ page: 1, per_page: 20, total: 2, total_pages: 1 })
    const drafts = (await api.get('/api/mail/campaigns?status=draft'))
      .body as unknown as Paginated<TCampaignSummary>
    expect(drafts.data.map((campaign) => campaign.id)).toEqual(['cmp_b'])
    const search = (await api.get('/api/mail/campaigns?q=alp'))
      .body as unknown as Paginated<TCampaignSummary>
    expect(search.data.map((campaign) => campaign.id)).toEqual(['cmp_a'])
    expect((await api.get('/api/mail/campaigns?sort=bogus')).status).toBe(400)
  })
})

describe('campaign recipients (6.2.11)', () => {
  let api: ApiClient

  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
    await insertCampaign(db, { id: 'cmp_1', status: 'draft' })
  })

  async function upload(body: unknown) {
    return api.send('POST', '/api/mail/campaigns/cmp_1/recipients', body)
  }

  it('lowercases, validates, deduplicates and stores suppressed addresses as skipped', async () => {
    await insertRecipients(db, 'cmp_1', [{ email: 'stored@acme.ai' }])
    await suppress('blocked@acme.ai')
    await suppress('@spam.example')
    const response = await upload({
      mode: 'append',
      recipients: [
        {
          email: 'Jane Doe <Jane@Acme.ai>',
          variables: { 'First Name': 'Jane', 'Company!': 'Acme' },
        },
        { email: 'jane@acme.ai' },
        { email: 'STORED@acme.ai' },
        { email: 'not-an-address' },
        { email: 'blocked@acme.ai' },
        { email: 'anyone@spam.example', name: 'Spam\nBot' },
        { email: 'num@acme.ai', variables: { seats: 12, active: true, note: null } },
      ],
    })
    expect(response.status).toBe(200)
    expect(response.body as unknown as TRecipientUploadResult).toEqual({
      inserted: 2,
      duplicates: 2,
      suppressed: 2,
      invalid: [{ index: 3, email: 'not-an-address', reason: 'not a valid email address' }],
      total: 5,
    })
    const rows = await recipientRows(db, 'cmp_1')
    expect(rows.map((row) => [row.position, row.email, row.status, row.skip_reason])).toEqual([
      [0, 'stored@acme.ai', 'pending', null],
      [1, 'jane@acme.ai', 'pending', null],
      [2, 'blocked@acme.ai', 'skipped', 'suppressed'],
      [3, 'anyone@spam.example', 'skipped', 'suppressed'],
      [4, 'num@acme.ai', 'pending', null],
    ])
    expect(rows[1]).toMatchObject({ name: 'Jane Doe' })
    expect(JSON.parse(rows[1].variables_json)).toEqual({ first_name: 'Jane', company: 'Acme' })
    expect(rows[3].name).toBe('Spam Bot')
    expect(JSON.parse(rows[4].variables_json)).toEqual({ seats: '12', active: 'true', note: '' })
    expect(await campaignRow(db, 'cmp_1')).toMatchObject({ recipients_total: 5, version: 2 })
  })

  it('rejects rows with unusable variables and keeps the rest', async () => {
    const tooMany = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`k${i}`, 'v']))
    const big = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`k${i}`, 'v'.repeat(950)]))
    const response = await upload({
      mode: 'append',
      recipients: [
        { email: 'a@acme.ai', variables: tooMany },
        { email: 'b@acme.ai', variables: { company: 'x'.repeat(1001) } },
        { email: 'c@acme.ai', variables: { '123': 'x' } },
        { email: 'd@acme.ai', variables: big },
        { email: 'e@acme.ai', name: 'n'.repeat(201) },
        { email: 'ok@acme.ai', variables: { company: 'Acme' } },
      ],
    })
    const result = response.body as unknown as TRecipientUploadResult
    expect(result.inserted).toBe(1)
    expect(result.invalid.map((row) => row.index)).toEqual([0, 1, 2, 3, 4])
    expect(result.invalid[0].reason).toBe('at most 30 variables per recipient')
    expect(result.invalid[2].reason).toBe('"123" is not a usable variable name')
    expect(result.invalid[3].reason).toBe('the variables take more than 8 KiB')
  })

  it('replaces the whole list in replace mode', async () => {
    await insertRecipients(db, 'cmp_1', [{ email: 'old@acme.ai' }, { email: 'keep@acme.ai' }])
    const response = await upload({
      mode: 'replace',
      recipients: [{ email: 'keep@acme.ai' }, { email: 'new@acme.ai' }],
    })
    expect(response.body).toMatchObject({ inserted: 2, duplicates: 0, total: 2 })
    expect((await recipientRows(db, 'cmp_1')).map((row) => [row.position, row.email])).toEqual([
      [0, 'keep@acme.ai'],
      [1, 'new@acme.ai'],
    ])
  })

  it('caps a campaign at 500 recipients and changes only drafts', async () => {
    const first = Array.from({ length: 499 }, (_, i) => ({ email: `r${i}@acme.ai` }))
    expect((await upload({ mode: 'append', recipients: first })).body).toMatchObject({
      inserted: 499,
      total: 499,
    })
    const over = await upload({
      mode: 'append',
      recipients: [{ email: 'x1@acme.ai' }, { email: 'x2@acme.ai' }],
    })
    expect(over.body).toMatchObject({ code: 'validation_failed', details: { room: 1 } })
    const tooBig = await upload({
      mode: 'append',
      recipients: Array.from({ length: 501 }, (_, i) => ({ email: `y${i}@acme.ai` })),
    })
    expect(tooBig.status).toBe(400)
    await db.prepare("UPDATE campaigns SET status = 'running', launched_at = 1, start_at = 1").run()
    const late = await upload({ mode: 'append', recipients: [{ email: 'late@acme.ai' }] })
    expect(late.body).toMatchObject({ code: 'invalid_state', details: { status: 'running' } })
    expect((await api.send('DELETE', '/api/mail/campaigns/cmp_1/recipients')).status).toBe(409)
    expect(
      (
        await api.send('POST', '/api/mail/campaigns/cmp_missing/recipients', {
          mode: 'append',
          recipients: [],
        })
      ).status,
    ).toBe(404)
  })

  it('lists recipients by position with filters and the delivery status of their message', async () => {
    await insertMessage(db, {
      id: 'msg_r1',
      kind: 'campaign',
      status: 'sent',
      providerId: 're_1',
      sentAt: NOW,
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_1',
    })
    await db.prepare("UPDATE messages SET delivery_status = 'bounced' WHERE id = 'msg_r1'").run()
    await insertRecipients(db, 'cmp_1', [
      { id: 'rcp_1', email: 'jane@acme.ai', name: 'Jane', status: 'sent', messageId: 'msg_r1' },
      { id: 'rcp_2', email: 'bob@acme.ai', variables: { company: 'Acme' } },
      { id: 'rcp_3', email: 'carol@other.io', status: 'skipped' },
    ])
    const all = (await api.get('/api/mail/campaigns/cmp_1/recipients?per_page=2'))
      .body as unknown as Paginated<TCampaignRecipient>
    expect(all.pagination).toEqual({ page: 1, per_page: 2, total: 3, total_pages: 2 })
    expect(all.data[0]).toMatchObject({
      id: 'rcp_1',
      position: 0,
      status: 'sent',
      message_id: 'msg_r1',
      delivery_status: 'bounced',
      variables: {},
    })
    expect(all.data[1]).toMatchObject({ id: 'rcp_2', variables: { company: 'Acme' } })
    const skipped = (await api.get('/api/mail/campaigns/cmp_1/recipients?status=skipped'))
      .body as unknown as Paginated<TCampaignRecipient>
    expect(skipped.data.map((row) => row.id)).toEqual(['rcp_3'])
    const search = (await api.get('/api/mail/campaigns/cmp_1/recipients?q=jan'))
      .body as unknown as Paginated<TCampaignRecipient>
    expect(search.data.map((row) => row.id)).toEqual(['rcp_1'])
    expect((await api.get('/api/mail/campaigns/cmp_missing/recipients')).status).toBe(404)

    expect((await api.send('DELETE', '/api/mail/campaigns/cmp_1/recipients')).status).toBe(204)
    expect(await campaignRow(db, 'cmp_1')).toMatchObject({ recipients_total: 0, version: 2 })
  })
})

describe('campaign preview and test send', () => {
  let api: ApiClient

  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
    await insertCampaign(db, { id: 'cmp_1', status: 'draft', subject: 'Hi {{first_name}}' })
    await insertRecipients(db, 'cmp_1', [
      { id: 'rcp_1', email: 'jane@acme.ai', name: 'Jane Doe', variables: { company: 'Acme' } },
      { id: 'rcp_2', email: 'bob@other.io', variables: { company: ' ' } },
      { id: 'rcp_3', email: 'carol@acme.ai', status: 'skipped' },
    ])
  })

  it('renders the first pending recipients and counts missing values in SQL', async () => {
    const response = await api.send('POST', '/api/mail/campaigns/cmp_1/preview', {})
    const preview = response.body as unknown as TCampaignPreview
    expect(preview.summary).toEqual({
      template_variables: ['first_name', 'company'],
      missing: { company: 1 },
    })
    expect(preview.data).toEqual([
      {
        recipient_id: 'rcp_1',
        to: 'jane@acme.ai',
        subject: 'Hi Jane',
        body_text: 'Hi Jane, a note for Acme.\n\n--\nReply "unsubscribe" to opt out.',
        missing_variables: [],
      },
      {
        recipient_id: 'rcp_2',
        to: 'bob@other.io',
        subject: 'Hi',
        body_text: 'Hi , a note for  .\n\n--\nReply "unsubscribe" to opt out.',
        missing_variables: ['company'],
      },
    ])
    const chosen = (
      await api.send('POST', '/api/mail/campaigns/cmp_1/preview', {
        recipient_ids: ['rcp_3'],
      })
    ).body as unknown as TCampaignPreview
    expect(chosen.data.map((row) => row.recipient_id)).toEqual(['rcp_3'])
    const limited = (await api.send('POST', '/api/mail/campaigns/cmp_1/preview', { limit: 1 }))
      .body as unknown as TCampaignPreview
    expect(limited.data).toHaveLength(1)
    expect(
      (await api.send('POST', '/api/mail/campaigns/cmp_1/preview', { limit: 11 })).status,
    ).toBe(400)
  })

  it('sends a test to the caller through the inline path and records it on the campaign', async () => {
    await insertAttachment(db, env.FILES, { id: 'att_pdf' })
    await db
      .prepare(
        "INSERT INTO campaign_attachments (campaign_id, attachment_id, position) VALUES ('cmp_1', 'att_pdf', 0)",
      )
      .run()
    const response = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {})
    expect(response.status).toBe(200)
    const result = response.body as unknown as TSendResult
    expect(result.dispatch).toEqual({ state: 'sent', detail: null })
    expect(result.message).toMatchObject({
      kind: 'test',
      status: 'sent',
      to: ['riandradiva@weaveward.com'],
      subject: '[Test] Hi Jane',
      campaign: { id: 'cmp_1', name: 'Launch week' },
      attachments: [{ id: 'att_pdf' }],
    })
    const call = api.h.mailer.calls[0]
    expect(call.email.headers).toEqual({
      'List-Unsubscribe': '<mailto:sales@weaveward.com?subject=unsubscribe>',
    })
    expect(call.email.attachments).toEqual([{ filename: 'att_pdf.pdf', contentBase64: 'JVBERg==' }])
    expect(call.email.tags).toContainEqual({ name: 'kind', value: 'test' })
    const row = await messageRow(db, result.message.id)
    expect(row).toMatchObject({ cap_day: TODAY, quota_cost: 1, max_attempts: 4 })
    expect((await campaignRow(db, 'cmp_1')).test_sent_at).toBe(NOW)
    expect(await auditActions(db)).toEqual(['campaign.test_sent'])
  })

  it('only reaches team members or sender-domain addresses', async () => {
    await seedUser(db, { email: 'partner@outside.io', now: NOW })
    const outsider = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {
      to: 'stranger@outside.io',
    })
    expect(outsider.body).toMatchObject({
      code: 'validation_failed',
      details: { fields: { to: expect.stringContaining('team member') } },
    })
    const teammate = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {
      to: 'Partner <Partner@Outside.io>',
      recipient_id: 'rcp_2',
    })
    expect((teammate.body as unknown as TSendResult).message.to).toEqual(['partner@outside.io'])
    const domain = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {
      to: 'support@weaveward.com',
    })
    expect(domain.status).toBe(200)
    expect(api.h.mailer.calls.map((call) => call.email.to[0])).toEqual([
      'partner@outside.io',
      'support@weaveward.com',
    ])
    expect(
      (await api.send('POST', '/api/mail/campaigns/cmp_1/test', { recipient_id: 'rcp_nope' }))
        .status,
    ).toBe(404)
  })

  it('answers 409 at the cap, leaves no test message behind and refuses suppressed or bad content', async () => {
    await setCap(db, 0)
    const capped = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {})
    expect(capped.body).toMatchObject({ code: 'daily_cap_reached', details: { daily_cap: 0 } })
    expect(await campaignMessages(db, 'cmp_1')).toEqual([])
    await setCap(db, null)

    await suppress('riandradiva@weaveward.com')
    const suppressed = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {})
    expect(suppressed.body).toMatchObject({
      code: 'suppressed_recipient',
      details: { addresses: ['riandradiva@weaveward.com'] },
    })

    await db
      .prepare("UPDATE campaigns SET subject_template = '  ', from_address = 'root@weaveward.com'")
      .run()
    const invalid = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {
      to: 'support@weaveward.com',
    })
    expect(Object.keys((invalid.body as { details: { fields: object } }).details.fields)).toEqual([
      'from_address',
      'subject_template',
    ])
    expect(api.h.mailer.calls).toHaveLength(0)
  })

  it('reports a provider rejection as a failed test and audits it as mail.failed', async () => {
    api.h.overrides.mailer = fakeMailer([rejected('invalid', 422)])
    const response = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {})
    expect((response.body as unknown as TSendResult).dispatch.state).toBe('failed')
    expect((await campaignRow(db, 'cmp_1')).test_sent_at).toBeNull()
    expect(await auditActions(db)).toEqual(['mail.failed'])
  })

  it('renders for the test address when the campaign has no recipients yet', async () => {
    await db.prepare('DELETE FROM campaign_recipients').run()
    await db.prepare("UPDATE campaigns SET body_template = 'To {{email}}'").run()
    const response = await api.send('POST', '/api/mail/campaigns/cmp_1/test', {})
    expect(api.h.mailer.calls[0].email.text.startsWith('To riandradiva@weaveward.com')).toBe(true)
    expect((response.body as unknown as TSendResult).message.subject).toBe('[Test] Hi')
  })
})

describe('campaign launch, pause, resume and cancel', () => {
  let api: ApiClient

  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
    await insertCampaign(db, { id: 'cmp_1', status: 'draft', version: 3 })
    await insertRecipients(db, 'cmp_1', [
      { id: 'rcp_1', email: 'jane@acme.ai', name: 'Jane', variables: { company: 'Acme' } },
      { id: 'rcp_2', email: 'bob@acme.ai' },
      { id: 'rcp_3', email: 'carol@acme.ai', variables: { company: '' } },
    ])
  })

  it('answers 422 with the missing counts, then skips those recipients with skip_missing', async () => {
    const refused = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', { version: 3 })
    expect(refused.status).toBe(422)
    expect(refused.body).toMatchObject({
      code: 'missing_variables',
      details: { variables: { company: 2 } },
    })
    expect((await campaignRow(db, 'cmp_1')).status).toBe('draft')

    const launched = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', {
      version: 3,
      skip_missing: true,
    })
    expect(launched.status).toBe(200)
    expect(launched.body).toMatchObject({
      status: 'running',
      version: 4,
      launched_at: new Date(NOW).toISOString(),
      start_at: new Date(NOW).toISOString(),
      counts: { pending: 1, skipped: 2 },
    })
    const rows = await recipientRows(db, 'cmp_1')
    expect(rows.map((row) => [row.id, row.status, row.skip_reason])).toEqual([
      ['rcp_1', 'pending', null],
      ['rcp_2', 'skipped', 'missing_variables'],
      ['rcp_3', 'skipped', 'missing_variables'],
    ])
    expect(await auditActions(db)).toEqual(['campaign.launched'])
    const relaunch = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', { version: 4 })
    expect(relaunch.body).toMatchObject({ code: 'invalid_state', details: { status: 'running' } })
  })

  it('schedules a launch with a future start and validates the start time', async () => {
    await db.prepare("UPDATE campaigns SET body_template = 'Hi {{first_name}}'").run()
    const startAt = new Date(NOW + 3_600_000).toISOString()
    const noOffset = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', {
      version: 3,
      start_at: '2026-10-25T12:00:00',
    })
    expect(noOffset.status).toBe(400)
    const past = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', {
      version: 3,
      start_at: new Date(NOW - 3_600_000).toISOString(),
    })
    expect(past.body).toMatchObject({
      details: { fields: { start_at: 'must not be in the past' } },
    })
    const stale = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', { version: 2 })
    expect(stale.body).toMatchObject({ code: 'version_conflict', details: { current_version: 3 } })
    const scheduled = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', {
      version: 3,
      start_at: startAt,
    })
    expect(scheduled.body).toMatchObject({ status: 'scheduled', start_at: startAt })
  })

  it('requires the sender rule, a subject, a body and a pending recipient', async () => {
    await db
      .prepare(
        "UPDATE campaigns SET from_address = 'sales@elsewhere.io', subject_template = '', body_template = ' '",
      )
      .run()
    await db
      .prepare("UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'suppressed'")
      .run()
    const response = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', { version: 3 })
    expect(response.status).toBe(400)
    expect(Object.keys((response.body as { details: { fields: object } }).details.fields)).toEqual([
      'from_address',
      'subject_template',
      'body_template',
      'recipients',
    ])
  })

  it('refuses skip_missing when every pending recipient lacks a value', async () => {
    await db.prepare("UPDATE campaigns SET body_template = '{{tool}}'").run()
    const response = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', {
      version: 3,
      skip_missing: true,
    })
    expect(response.body).toMatchObject({
      details: { fields: { recipients: 'every pending recipient is missing a template variable' } },
    })
    expect((await recipientRows(db, 'cmp_1')).every((row) => row.status === 'pending')).toBe(true)
  })

  it('checks up to 30 template variables per recipient and refuses templates that need more', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `v${i}`)
    await db
      .prepare('UPDATE campaigns SET body_template = ?1')
      .bind(names.map((name) => `{{${name}}}`).join(' '))
      .run()
    const full = Object.fromEntries(names.map((name) => [name, 'x']))
    await db
      .prepare('UPDATE campaign_recipients SET variables_json = ?1')
      .bind(JSON.stringify(full))
      .run()
    const partial = Object.fromEntries(names.filter((name) => name !== 'v7').map((n) => [n, 'x']))
    await db
      .prepare("UPDATE campaign_recipients SET variables_json = ?1 WHERE id = 'rcp_2'")
      .bind(JSON.stringify(partial))
      .run()
    const refused = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', { version: 3 })
    expect(refused.body).toMatchObject({ details: { variables: { v7: 1 } } })
    const launched = await api.send('POST', '/api/mail/campaigns/cmp_1/launch', {
      version: 3,
      skip_missing: true,
    })
    expect(launched.body).toMatchObject({ status: 'running', counts: { pending: 2, skipped: 1 } })

    await insertCampaign(db, { id: 'cmp_wide', status: 'draft', version: 1 })
    await insertRecipients(db, 'cmp_wide', [{ email: 'jane@acme.ai' }])
    const wide = Array.from({ length: 120 }, (_, i) => `{{w${i}}}`).join(' ')
    await db
      .prepare("UPDATE campaigns SET body_template = ?1 WHERE id = 'cmp_wide'")
      .bind(wide)
      .run()
    for (const action of ['preview', 'launch']) {
      const response = await api.send('POST', `/api/mail/campaigns/cmp_wide/${action}`, {
        version: 1,
        skip_missing: true,
      })
      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({
        code: 'validation_failed',
        details: {
          fields: { body_template: 'uses 120 template variables; a recipient carries at most 30' },
        },
      })
    }
    expect((await campaignRow(db, 'cmp_wide')).status).toBe('draft')
  })

  it('pauses, keeps queued messages unclaimable, and resumes', async () => {
    await db.prepare("UPDATE campaigns SET status = 'running', launched_at = 1, start_at = 1").run()
    await insertMessage(db, {
      id: 'msg_q',
      kind: 'campaign',
      status: 'queued',
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_1',
      priority: 10,
    })
    await db
      .prepare(
        "UPDATE campaign_recipients SET status = 'queued', message_id = 'msg_q' WHERE id = 'rcp_1'",
      )
      .run()
    const paused = await api.send('POST', '/api/mail/campaigns/cmp_1/pause', {})
    expect(paused.body).toMatchObject({ status: 'paused', paused_reason: 'user' })
    await runMailTick(api.h.deps())
    expect((await messageRow(db, 'msg_q')).status).toBe('queued')
    expect(api.h.mailer.calls).toHaveLength(0)
    expect((await api.send('POST', '/api/mail/campaigns/cmp_1/pause', {})).status).toBe(409)

    const resumed = await api.send('POST', '/api/mail/campaigns/cmp_1/resume', {})
    expect(resumed.body).toMatchObject({ status: 'running', paused_reason: null })
    expect(await auditActions(db)).toEqual(['campaign.paused', 'campaign.resumed'])
    expect((await api.send('POST', '/api/mail/campaigns/cmp_1/resume', {})).status).toBe(409)
  })

  it('needs an acknowledgement to resume after an automatic pause', async () => {
    await db
      .prepare(
        "UPDATE campaigns SET status = 'paused', paused_reason = 'complaint', launched_at = 1, start_at = ?1",
      )
      .bind(NOW + 3_600_000)
      .run()
    const refused = await api.send('POST', '/api/mail/campaigns/cmp_1/resume', {})
    expect(refused.body).toMatchObject({
      code: 'invalid_state',
      details: { reason: 'acknowledge_required', paused_reason: 'complaint' },
    })
    const resumed = await api.send('POST', '/api/mail/campaigns/cmp_1/resume', {
      acknowledge: true,
    })
    expect(resumed.body).toMatchObject({ status: 'scheduled', paused_reason: null })
  })

  it('cancels in one conditional batch while a sending message finishes normally', async () => {
    await db.prepare("UPDATE campaigns SET status = 'running', launched_at = 1, start_at = 1").run()
    await insertMessage(db, {
      id: 'msg_queued',
      kind: 'campaign',
      status: 'queued',
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_1',
    })
    await insertMessage(db, {
      id: 'msg_sending',
      kind: 'campaign',
      status: 'queued',
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_2',
      to: ['bob@acme.ai'],
    })
    await claimForTest(db, 'msg_sending', 'lease_live')
    await db.batch([
      db.prepare(
        "UPDATE campaign_recipients SET status = 'queued', message_id = 'msg_queued' WHERE id = 'rcp_1'",
      ),
      db.prepare(
        "UPDATE campaign_recipients SET status = 'queued', message_id = 'msg_sending' WHERE id = 'rcp_2'",
      ),
    ])

    const canceled = await api.send('POST', '/api/mail/campaigns/cmp_1/cancel', {})
    expect(canceled.body).toMatchObject({
      status: 'canceled',
      canceled_at: new Date(NOW).toISOString(),
    })
    expect((await messageRow(db, 'msg_queued')).status).toBe('canceled')
    expect((await messageRow(db, 'msg_sending')).status).toBe('sending')
    expect((await recipientRows(db, 'cmp_1')).map((row) => [row.id, row.status])).toEqual([
      ['rcp_1', 'canceled'],
      ['rcp_2', 'queued'],
      ['rcp_3', 'canceled'],
    ])

    const deps = api.h.deps()
    const outcome = await deps.pipeline.dispatchClaimed(
      'msg_sending',
      'lease_live',
      requestBudget(deps),
    )
    expect(outcome.state).toBe('sent')
    expect((await recipientRows(db, 'cmp_1'))[1].status).toBe('sent')
    expect(await sentToday(db)).toBe(1)
    expect(await auditActions(db)).toEqual(['campaign.canceled'])
    expect((await api.send('POST', '/api/mail/campaigns/cmp_1/cancel', {})).status).toBe(409)
    expect(await auditActions(db)).toEqual(['campaign.canceled'])
  })

  it('records one cancellation when two cancels race', async () => {
    let raced = false
    const racing = interceptDb(db, async (sql) => {
      if (
        raced ||
        !sql.some((text) => text.startsWith("UPDATE campaigns SET status = 'canceled'"))
      ) {
        return
      }
      raced = true
      await db
        .prepare("UPDATE campaigns SET status = 'canceled', canceled_at = ?1 WHERE id = 'cmp_1'")
        .bind(NOW)
        .run()
    })
    const client = api.withEnv(testEnv({ DB: racing }))
    const response = await client.send('POST', '/api/mail/campaigns/cmp_1/cancel', {})
    expect(raced).toBe(true)
    expect(response.body).toMatchObject({ code: 'invalid_state', details: { status: 'canceled' } })
    expect(await auditActions(db)).toEqual([])
  })

  it('skips nobody when a concurrent edit makes the launch lose its version race', async () => {
    let raced = false
    const racing = interceptDb(db, async (sql) => {
      if (
        raced ||
        !sql.some((text) => text.includes("status = 'skipped', skip_reason = 'missing_variables'"))
      ) {
        return
      }
      raced = true
      await db.prepare("UPDATE campaigns SET version = version + 1 WHERE id = 'cmp_1'").run()
    })
    const response = await api
      .withEnv(testEnv({ DB: racing }))
      .send('POST', '/api/mail/campaigns/cmp_1/launch', { version: 3, skip_missing: true })
    expect(raced).toBe(true)
    expect(response.body).toMatchObject({
      code: 'version_conflict',
      details: { current_version: 4 },
    })
    expect((await recipientRows(db, 'cmp_1')).every((row) => row.status === 'pending')).toBe(true)
    expect((await campaignRow(db, 'cmp_1')).status).toBe('draft')
    expect(await auditActions(db)).toEqual([])
  })

  it('keeps an automatic pause that lands while a plain resume is in flight', async () => {
    await db
      .prepare(
        "UPDATE campaigns SET status = 'paused', paused_reason = 'user', launched_at = 1, start_at = 1",
      )
      .run()
    let raced = false
    const racing = interceptDb(db, async (sql) => {
      if (raced || !sql.some((text) => text.includes('paused_reason = NULL'))) return
      raced = true
      await db.prepare("UPDATE campaigns SET paused_reason = 'complaint' WHERE id = 'cmp_1'").run()
    })
    const response = await api
      .withEnv(testEnv({ DB: racing }))
      .send('POST', '/api/mail/campaigns/cmp_1/resume', {})
    expect(raced).toBe(true)
    expect(response.status).toBe(409)
    expect(await campaignRow(db, 'cmp_1')).toMatchObject({
      status: 'paused',
      paused_reason: 'complaint',
    })
    expect(await auditActions(db)).toEqual([])
  })
})

describe('audit rows for draft changes (5.10)', () => {
  let api: ApiClient

  type AuditRow = {
    action: string
    actor_user_id: string | null
    subject_id: string | null
    summary: string
    detail_json: string | null
  }

  async function auditRows(): Promise<AuditRow[]> {
    const { results } = await db
      .prepare(
        'SELECT action, actor_user_id, subject_id, summary, detail_json FROM audit_log ORDER BY id',
      )
      .all<AuditRow>()
    return results
  }

  function described(rows: AuditRow[]) {
    return rows.map((row) => [row.action, row.summary, JSON.parse(row.detail_json ?? 'null')])
  }

  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('records an applied edit under the current name, and nothing for a stale version', async () => {
    await insertCampaign(db, { id: 'cmp_1', status: 'draft' })
    const path = '/api/mail/campaigns/cmp_1'
    expect((await api.send('PUT', path, { version: 1, subject_template: 'Hi' })).status).toBe(200)
    const renamed = await api.send('PUT', path, {
      version: 2,
      name: 'Launch v2',
      body_template: 'B',
    })
    expect(renamed.status).toBe(200)
    expect((await api.send('PUT', path, { version: 2, subject_template: 'Stale' })).status).toBe(
      409,
    )
    const rows = await auditRows()
    expect(described(rows)).toEqual([
      [
        'campaign.updated',
        'Riandra Diva updated the campaign "Launch week"',
        { fields: ['subject_template'], version: 2 },
      ],
      [
        'campaign.updated',
        'Riandra Diva updated the campaign "Launch v2"',
        { fields: ['body_template', 'name'], version: 3 },
      ],
    ])
    expect(rows.every((row) => row.actor_user_id === api.user.id)).toBe(true)
    expect(rows.every((row) => row.subject_id === 'cmp_1')).toBe(true)
  })

  it('records a deleted draft, and nothing when the campaign is not a draft', async () => {
    await insertCampaign(db, { id: 'cmp_1', status: 'draft' })
    await insertRecipients(db, 'cmp_1', [{ email: 'jane@acme.ai' }])
    await insertCampaign(db, { id: 'cmp_2', status: 'running' })
    expect((await api.send('DELETE', '/api/mail/campaigns/cmp_1')).status).toBe(204)
    expect((await api.send('DELETE', '/api/mail/campaigns/cmp_2')).status).toBe(409)
    expect((await api.send('DELETE', '/api/mail/campaigns/cmp_missing')).status).toBe(404)
    expect(described(await auditRows())).toEqual([
      [
        'campaign.deleted',
        'Riandra Diva deleted the draft campaign "Launch week"',
        { recipients: 1 },
      ],
    ])
  })

  it('counts the recipients an upload stored and a clear removed', async () => {
    await insertCampaign(db, { id: 'cmp_1', status: 'draft' })
    await suppress('mark@spam.io')
    const path = '/api/mail/campaigns/cmp_1/recipients'
    const upload = (mode: 'append' | 'replace', emails: string[]) =>
      api.send('POST', path, { mode, recipients: emails.map((email) => ({ email })) })
    expect(
      (await upload('append', ['jane@acme.ai', 'mark@spam.io', 'jane@acme.ai'])).body,
    ).toMatchObject({ inserted: 1, suppressed: 1, duplicates: 1 })
    // Only addresses already stored: nothing changes, so nothing is recorded.
    expect((await upload('append', ['jane@acme.ai'])).body).toMatchObject({ inserted: 0 })
    expect((await upload('replace', ['solo@acme.ai'])).body).toMatchObject({ inserted: 1 })
    expect((await api.send('DELETE', path)).status).toBe(204)
    // Clearing an empty list removes nothing and records nothing.
    expect((await api.send('DELETE', path)).status).toBe(204)
    expect(described(await auditRows())).toEqual([
      [
        'campaign.recipients_uploaded',
        'Riandra Diva added 2 recipients to the campaign "Launch week" (1 suppressed)',
        { mode: 'append', stored: 2, suppressed: 1 },
      ],
      [
        'campaign.recipients_uploaded',
        'Riandra Diva replaced the recipients of the campaign "Launch week" with 1 recipient',
        { mode: 'replace', stored: 1, suppressed: 0 },
      ],
      [
        'campaign.recipients_cleared',
        'Riandra Diva removed 1 recipient from the campaign "Launch week"',
        { removed: 1 },
      ],
    ])
  })

  it('records no recipient change once the campaign has left the draft state', async () => {
    await insertCampaign(db, { id: 'cmp_1', status: 'running' })
    const path = '/api/mail/campaigns/cmp_1/recipients'
    const appended = await api.send('POST', path, {
      mode: 'append',
      recipients: [{ email: 'jane@acme.ai' }],
    })
    expect(appended.status).toBe(409)
    expect((await api.send('DELETE', path)).status).toBe(409)
    expect(await auditRows()).toEqual([])
  })
})
