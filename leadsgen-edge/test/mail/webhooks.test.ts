import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Env } from '../../src/env'
import { decodeBase64, encodeBase64 } from '../../src/lib/base64'
import { verifySvix } from '../../src/webhooks/svix'
import { resetDb } from '../support/db'
import { BASE_URL, makeWorker, testEnv, type TestWorker } from '../support/worker'
import bouncedFixture from '../fixtures/mail/resend-bounced.json?raw'
import complainedFixture from '../fixtures/mail/resend-complained.json?raw'
import deliveredFixture from '../fixtures/mail/resend-delivered.json?raw'
import sentFixture from '../fixtures/mail/resend-sent.json?raw'
import { campaignRow, insertCampaign, insertRecipients, interceptDb } from './campaign-helpers'
import { claimForTest, harness, insertMessage, NOW, type Harness } from './helpers'

const db = env.DB
// The Svix documentation test secret (also in vitest.config.ts and the secret-scan allowlist).
const TEST_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
const NOW_SECONDS = Math.floor(NOW / 1000)

type Payload = { type: string; data: Record<string, unknown> }

async function sign(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    decodeBase64(secret.slice('whsec_'.length)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  )
  return `v1,${encodeBase64(new Uint8Array(mac))}`
}

function payload(fixture: string, change: (event: Payload) => void = () => {}): string {
  const event = JSON.parse(fixture) as Payload
  change(event)
  return JSON.stringify(event)
}

async function events() {
  const { results } = await db
    .prepare(
      'SELECT svix_id, type, provider_id, status, received_at FROM webhook_events ORDER BY svix_id',
    )
    .run()
  return results
}

async function suppressions() {
  const { results } = await db
    .prepare('SELECT address, reason, detail, source_message_id FROM suppressions ORDER BY address')
    .run()
  return results
}

async function auditRows() {
  const { results } = await db
    .prepare(
      'SELECT action, actor_type, subject_type, subject_id, summary FROM audit_log ORDER BY id',
    )
    .run()
  return results
}

describe('verifySvix (9.2)', () => {
  const vector = {
    id: 'msg_p5jXN8AQM9LWM0D4loKWxJek',
    timestamp: '1614265330',
    signature: 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
  }
  const body = '{"test": 2432232314}'

  it('accepts the Svix documentation vector, among entries of other versions', async () => {
    expect(await verifySvix(vector, body, [TEST_SECRET], 1614265330)).toBe('ok')
    const listed = { ...vector, signature: `v0,AAAA v1,bm90LWl0 ${vector.signature}` }
    expect(await verifySvix(listed, body, [TEST_SECRET], 1614265330)).toBe('ok')
    expect(
      await verifySvix(vector, new TextEncoder().encode(body), [TEST_SECRET], 1614265330),
    ).toBe('ok')
  })

  it('allows 300 seconds of skew in both directions and no more', async () => {
    expect(await verifySvix(vector, body, [TEST_SECRET], 1614265330 + 300)).toBe('ok')
    expect(await verifySvix(vector, body, [TEST_SECRET], 1614265330 - 300)).toBe('ok')
    expect(await verifySvix(vector, body, [TEST_SECRET], 1614265330 + 301)).toBe('stale')
    expect(await verifySvix(vector, body, [TEST_SECRET], 1614265330 - 301)).toBe('stale')
  })

  it('tries every configured secret, so a secret can be rotated', async () => {
    const fresh = `whsec_${encodeBase64(crypto.getRandomValues(new Uint8Array(24)))}`
    expect(await verifySvix(vector, body, [fresh, TEST_SECRET], 1614265330)).toBe('ok')
    expect(await verifySvix(vector, body, [fresh], 1614265330)).toBe('bad_signature')
    expect(await verifySvix(vector, body, ['whsec_!!!', TEST_SECRET], 1614265330)).toBe('ok')
  })

  it('rejects missing headers, malformed timestamps and altered bodies', async () => {
    expect(await verifySvix({ ...vector, id: null }, body, [TEST_SECRET], 1614265330)).toBe(
      'missing_headers',
    )
    expect(
      await verifySvix({ ...vector, id: 'x'.repeat(129) }, body, [TEST_SECRET], 1614265330),
    ).toBe('missing_headers')
    expect(await verifySvix({ ...vector, signature: '' }, body, [TEST_SECRET], 1614265330)).toBe(
      'missing_headers',
    )
    expect(
      await verifySvix({ ...vector, timestamp: '16142653.30' }, body, [TEST_SECRET], 1614265330),
    ).toBe('bad_timestamp')
    expect(await verifySvix(vector, '{"test": 2432232315}', [TEST_SECRET], 1614265330)).toBe(
      'bad_signature',
    )
    expect(
      await verifySvix({ ...vector, signature: 'v1,%%%' }, body, [TEST_SECRET], 1614265330),
    ).toBe('bad_signature')
  })
})

describe('POST /api/webhooks/resend (9)', () => {
  let h: Harness
  let worker: TestWorker
  let counter = 0

  async function post(
    body: string,
    options: { id?: string; timestamp?: number; signature?: string; workerEnv?: Env } = {},
  ) {
    counter += 1
    const id = options.id ?? `msg_svix_${counter}`
    const timestamp = options.timestamp ?? NOW_SECONDS
    const signature = options.signature ?? (await sign(TEST_SECRET, id, timestamp, body))
    const response = await worker.fetch(
      new Request(`${BASE_URL}/api/webhooks/resend`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'svix-id': id,
          'svix-timestamp': String(timestamp),
          'svix-signature': signature,
        },
        body,
      }),
      undefined,
      options.workerEnv,
    )
    return { status: response.status, body: (await response.json()) as Record<string, unknown> }
  }

  beforeEach(async () => {
    await resetDb(db)
    h = harness()
    worker = makeWorker(h.overrides)
    await insertCampaign(db, { id: 'cmp_1', name: 'Launch week', status: 'running' })
    await insertMessage(db, {
      id: 'msg_hooked',
      kind: 'campaign',
      status: 'sent',
      providerId: 're_000001',
      sentAt: NOW - 60_000,
      campaignId: 'cmp_1',
      campaignRecipientId: 'rcp_1',
      to: ['jane@acme.ai'],
    })
    await insertRecipients(db, 'cmp_1', [
      { id: 'rcp_1', email: 'jane@acme.ai', status: 'sent', messageId: 'msg_hooked' },
    ])
  })

  it('records delivery on the message, without a session or CSRF headers', async () => {
    const response = await post(deliveredFixture, { id: 'msg_svix_delivered' })
    expect(response).toEqual({ status: 200, body: { ok: true } })
    const row = await db
      .prepare(
        "SELECT delivery_status, delivery_detail, delivery_updated_at, provider_message_id, status FROM messages WHERE id = 'msg_hooked'",
      )
      .first()
    expect(row).toEqual({
      delivery_status: 'delivered',
      delivery_detail: null,
      delivery_updated_at: NOW,
      provider_message_id: '<outbound-1@email.amazonses.com>',
      status: 'sent',
    })
    expect(await events()).toEqual([
      {
        svix_id: 'msg_svix_delivered',
        type: 'email.delivered',
        provider_id: 're_000001',
        status: 'processed',
        received_at: NOW,
      },
    ])
  })

  it('only moves delivery status forward', async () => {
    await post(deliveredFixture)
    await post(payload(deliveredFixture, (event) => (event.type = 'email.delivery_delayed')))
    const status = async () =>
      (await db.prepare("SELECT delivery_status FROM messages WHERE id = 'msg_hooked'").first())
        ?.delivery_status
    expect(await status()).toBe('delivered')
    await post(payload(complainedFixture))
    expect(await status()).toBe('complained')
    await post(payload(bouncedFixture))
    expect(await status()).toBe('complained')
  })

  it('suppresses the recipients of a permanent bounce, but not of a transient one', async () => {
    await post(
      payload(bouncedFixture, (event) => {
        ;(event.data.bounce as { type: string }).type = 'Transient'
      }),
    )
    expect(await suppressions()).toEqual([])
    const row = await db
      .prepare("SELECT delivery_status, delivery_detail FROM messages WHERE id = 'msg_hooked'")
      .first()
    expect(row).toEqual({
      delivery_status: 'bounced',
      delivery_detail: "Transient/General: The recipient's mailbox does not exist.",
    })

    await post(bouncedFixture)
    expect(await suppressions()).toEqual([
      {
        address: 'jane@acme.ai',
        reason: 'bounce',
        detail: "Permanent/General: The recipient's mailbox does not exist.",
        source_message_id: 'msg_hooked',
      },
    ])
    expect(await auditRows()).toEqual([
      {
        action: 'settings.suppression_added',
        actor_type: 'webhook',
        subject_type: 'suppression',
        subject_id: 'jane@acme.ai',
        summary: 'jane@acme.ai bounced permanently; it is now suppressed',
      },
    ])
    await post(bouncedFixture)
    expect((await auditRows()).length).toBe(1)
  })

  it('pauses the campaign of a complaint and suppresses the complainer', async () => {
    await post(complainedFixture)
    expect(await campaignRow(db, 'cmp_1')).toMatchObject({
      status: 'paused',
      paused_reason: 'complaint',
    })
    expect(await suppressions()).toMatchObject([{ address: 'jane@acme.ai', reason: 'complaint' }])
    expect((await auditRows()).map((row) => [row.action, row.actor_type, row.summary])).toEqual([
      [
        'settings.suppression_added',
        'webhook',
        'jane@acme.ai marked a message as spam; it is now suppressed',
      ],
      [
        'campaign.auto_paused',
        'webhook',
        'Campaign "Launch week" paused automatically: a recipient marked a message as spam',
      ],
    ])
    // A second complaint (another event, same millisecond) changes nothing and records nothing.
    await post(complainedFixture)
    expect(await auditRows()).toHaveLength(2)
  })

  it('still suppresses for a message it does not know and records it as unmatched', async () => {
    await post(
      payload(bouncedFixture, (event) => {
        event.data.email_id = 're_from_the_rust_app'
        event.data.tags = []
        event.data.to = ['someone@else.io']
      }),
      { id: 'msg_svix_unknown' },
    )
    expect(await suppressions()).toEqual([
      {
        address: 'someone@else.io',
        reason: 'bounce',
        detail:
          "webhook: unknown message; Permanent/General: The recipient's mailbox does not exist.",
        source_message_id: null,
      },
    ])
    expect(await events()).toMatchObject([{ svix_id: 'msg_svix_unknown', status: 'unmatched' }])
  })

  it('treats a repeated svix-id as a no-op', async () => {
    await post(bouncedFixture, { id: 'msg_svix_same' })
    await db.prepare('DELETE FROM suppressions').run()
    const again = await post(bouncedFixture, { id: 'msg_svix_same' })
    expect(again).toEqual({ status: 200, body: { ok: true } })
    expect(await suppressions()).toEqual([])
    expect((await events()).length).toBe(1)
  })

  it('rolls the whole batch back when a concurrent delivery stored the event first', async () => {
    const racing = interceptDb(db, async (sql) => {
      if (!sql.some((text) => text.startsWith('INSERT INTO webhook_events'))) return
      await db
        .prepare(
          "INSERT OR IGNORE INTO webhook_events (svix_id, type, status, received_at) VALUES ('msg_svix_race', 'email.bounced', 'processed', 1)",
        )
        .run()
    })
    const response = await post(bouncedFixture, {
      id: 'msg_svix_race',
      workerEnv: testEnv({ DB: racing }),
    })
    expect(response).toEqual({ status: 200, body: { ok: true } })
    expect(await suppressions()).toEqual([])
    expect(await auditRows()).toEqual([])
    expect(
      (await db.prepare("SELECT delivery_status FROM messages WHERE id = 'msg_hooked'").first())
        ?.delivery_status,
    ).toBeNull()
  })

  it('stores the RFC Message-ID from email.sent and back-fills reply links', async () => {
    await db
      .prepare("UPDATE messages SET thread_key = 'msg:msg_hooked' WHERE id = 'msg_hooked'")
      .run()
    await db
      .prepare(
        `INSERT INTO inbound_messages (id, received_at, envelope_from, envelope_to, in_reply_to, thread_key,
           raw_size, parse_status, forward_status)
         VALUES ('inb_early', ?1, 'grace@ledgerly.ai', 'sales@weaveward.com', '<outbound-1@email.amazonses.com>',
           '<outbound-1@email.amazonses.com>', 10, 'parsed', 'forwarded')`,
      )
      .bind(NOW)
      .run()
    await post(sentFixture)
    expect(
      await db.prepare("SELECT provider_message_id FROM messages WHERE id = 'msg_hooked'").first(),
    ).toEqual({ provider_message_id: '<outbound-1@email.amazonses.com>' })
    expect(
      await db
        .prepare(
          "SELECT linked_message_id, thread_key FROM inbound_messages WHERE id = 'inb_early'",
        )
        .first(),
    ).toEqual({ linked_message_id: 'msg_hooked', thread_key: 'msg:msg_hooked' })
  })

  it('finds a message by its message_id tag before its provider id is stored', async () => {
    await insertMessage(db, { id: 'msg_inflight', status: 'queued', to: ['bob@acme.ai'] })
    await claimForTest(db, 'msg_inflight', 'lease_1')
    await post(
      payload(deliveredFixture, (event) => {
        event.data.email_id = 're_not_stored_yet'
        event.data.tags = [{ name: 'message_id', value: 'msg_inflight' }]
      }),
    )
    expect(
      await db
        .prepare(
          "SELECT status, delivery_status, provider_id FROM messages WHERE id = 'msg_inflight'",
        )
        .first(),
    ).toEqual({ status: 'sending', delivery_status: 'delivered', provider_id: null })
  })

  it('acknowledges event types it does not act on', async () => {
    const opened = await post(payload(deliveredFixture, (event) => (event.type = 'email.opened')))
    const domain = await post(JSON.stringify({ type: 'domain.updated', data: { id: 'd_1' } }))
    expect([opened.status, domain.status]).toEqual([200, 200])
    expect((await events()).map((event) => event.status)).toEqual(['ignored', 'ignored'])
    expect(
      (await db.prepare("SELECT delivery_status FROM messages WHERE id = 'msg_hooked'").first())
        ?.delivery_status,
    ).toBeNull()
  })

  it('fails closed without a secret and refuses bad signatures, stale times and large bodies', async () => {
    const unconfigured = await post(deliveredFixture, {
      workerEnv: testEnv({ RESEND_WEBHOOK_SECRET: '' }),
    })
    expect(unconfigured).toEqual({
      status: 503,
      body: { error: 'webhook not configured', code: 'not_configured' },
    })
    const forged = await post(deliveredFixture, {
      signature: await sign(
        `whsec_${encodeBase64(new Uint8Array(24))}`,
        'x',
        NOW_SECONDS,
        deliveredFixture,
      ),
    })
    expect(forged).toEqual({
      status: 400,
      body: { error: 'invalid signature', code: 'validation_failed' },
    })
    const stale = await post(deliveredFixture, { timestamp: NOW_SECONDS - 301 })
    expect(stale.status).toBe(400)
    const huge = await post(
      JSON.stringify({ type: 'email.delivered', pad: 'x'.repeat(300 * 1024) }),
    )
    expect(huge.status).toBe(413)
    expect(await events()).toEqual([])
  })

  it('refuses signed bodies that are not a webhook event', async () => {
    expect((await post('not json')).status).toBe(400)
    expect((await post(JSON.stringify({ data: {} }))).status).toBe(400)
  })
})
