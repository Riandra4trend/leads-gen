import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { readConfig } from '../../src/config'
import type { OutboundEmail } from '../../src/contracts/mail'
import { encodeBase64 } from '../../src/lib/base64'
import { formatFrom } from '../../src/lib/email-address'
import {
  createResendMailer,
  RESEND_EMAILS_URL,
  RESEND_USER_AGENT,
  resendRequestBody,
} from '../../src/mail/resend'
import { fakeFetch, type FakeRouteSpec } from '../support/fake-fetch'

const API_KEY = 're_test_placeholder'

function resendConfig(apiKey: string | undefined = API_KEY) {
  return readConfig({ ...env, MAILER: 'resend', RESEND_API_KEY: apiKey })
}

function email(overrides: Partial<OutboundEmail> = {}): OutboundEmail {
  return {
    from: 'Weaveward Sales <sales@weaveward.com>',
    to: ['jane@acme.ai'],
    cc: [],
    bcc: [],
    replyTo: null,
    subject: 'Hello',
    text: 'Body',
    headers: {},
    attachments: [],
    tags: [
      { name: 'app', value: 'leadsgen' },
      { name: 'message_id', value: 'msg_000001' },
      { name: 'kind', value: 'compose' },
    ],
    ...overrides,
  }
}

function capture(response: FakeRouteSpec = { status: 200, body: '{"id":"re_123"}' }) {
  const bodies: string[] = []
  const fetcher = fakeFetch({
    [RESEND_EMAILS_URL]: async (request) => {
      bodies.push(await request.text())
      return response
    },
  })
  return { fetcher, bodies }
}

describe('Resend request (port of cloudflare_request_matches_rest_schema)', () => {
  it('sends the Rust fields in the Resend shape', async () => {
    const { fetcher, bodies } = capture()
    const mailer = createResendMailer(resendConfig(), fetcher)
    const pdf = encodeBase64(new TextEncoder().encode('%PDF'))
    expect(pdf).toBe('JVBERg==')

    const result = await mailer.send(
      email({
        from: formatFrom('Maulana', 'hello@msdqn.dev'),
        to: ['grace@ledgerly.ai'],
        replyTo: 'me@gmail.com',
        text: 'Body',
        attachments: [{ filename: 'Resume.PDF', contentBase64: pdf }],
      }),
      'msg_000001:g1',
    )

    expect(result).toEqual({
      kind: 'accepted',
      providerId: 're_123',
      quota: { daily: null, monthly: null },
    })
    const json = JSON.parse(bodies[0]) as Record<string, unknown>
    expect(json.to).toEqual(['grace@ledgerly.ai'])
    expect(json.from).toBe('Maulana <hello@msdqn.dev>')
    expect(json.reply_to).toBe('me@gmail.com')
    expect(json.text).toBe('Body')
    expect(json.attachments).toEqual([{ filename: 'Resume.PDF', content: 'JVBERg==' }])
  })
})

describe('Resend request format', () => {
  it('uses POST, the endpoint, the bearer key, JSON, an explicit User-Agent and the key', async () => {
    const { fetcher } = capture()
    await createResendMailer(resendConfig(), fetcher).send(email(), 'msg_000001:g2')
    expect(fetcher.calls).toHaveLength(1)
    const call = fetcher.calls[0]
    expect(call.url).toBe('https://api.resend.com/emails')
    expect(call.method).toBe('POST')
    expect(call.headers.authorization).toBe(`Bearer ${API_KEY}`)
    expect(call.headers['content-type']).toBe('application/json')
    expect(call.headers['user-agent']).toBe(RESEND_USER_AGENT)
    expect(call.headers['user-agent']).toBe('leadsgen-edge/1.0 (+https://sales.weaveward.com)')
    expect(call.headers['idempotency-key']).toBe('msg_000001:g2')
  })

  it('omits empty arrays, a null reply-to and empty headers, and always sends tags', () => {
    const json = JSON.parse(resendRequestBody(email())) as Record<string, unknown>
    expect(Object.keys(json).sort()).toEqual(['from', 'subject', 'tags', 'text', 'to'])
    expect(json.tags).toEqual([
      { name: 'app', value: 'leadsgen' },
      { name: 'message_id', value: 'msg_000001' },
      { name: 'kind', value: 'compose' },
    ])
  })

  it('includes cc, bcc, reply_to and threading headers when present', () => {
    const json = JSON.parse(
      resendRequestBody(
        email({
          cc: ['cc@acme.ai'],
          bcc: ['boss@weaveward.com'],
          replyTo: 'sales@weaveward.com',
          headers: { 'In-Reply-To': '<a@acme.ai>', References: '<a@acme.ai>' },
        }),
      ),
    ) as Record<string, unknown>
    expect(json.cc).toEqual(['cc@acme.ai'])
    expect(json.bcc).toEqual(['boss@weaveward.com'])
    expect(json.reply_to).toBe('sales@weaveward.com')
    expect(json.headers).toEqual({ 'In-Reply-To': '<a@acme.ai>', References: '<a@acme.ai>' })
  })

  it('splices base64 attachment text verbatim after the envelope', () => {
    const content = 'QUJD'.repeat(1000)
    const body = resendRequestBody(
      email({
        attachments: [
          { filename: 'a "quoted" name.txt', contentBase64: content },
          { filename: 'b.pdf', contentBase64: 'JVBERg==' },
        ],
      }),
    )
    expect(body).toContain(`"content":"${content}"`)
    expect(body.endsWith('"content":"JVBERg=="}]}')).toBe(true)
    const json = JSON.parse(body) as { attachments: { filename: string; content: string }[] }
    expect(json.attachments).toEqual([
      { filename: 'a "quoted" name.txt', content },
      { filename: 'b.pdf', content: 'JVBERg==' },
    ])
  })

  it('escapes content that would break out of the JSON string instead of splicing it', () => {
    const hostile = 'QUJD","to":["evil@example.com"],"x":"\\'
    const json = JSON.parse(
      resendRequestBody(email({ attachments: [{ filename: 'x.txt', contentBase64: hostile }] })),
    ) as { to: string[]; attachments: { content: string }[] }
    expect(json.to).toEqual(['jane@acme.ai'])
    expect(json.attachments[0].content).toBe(hostile)
  })
})

describe('Resend transport outcomes', () => {
  it('reports a timeout as an unknown outcome', async () => {
    const fetcher = (async () => {
      throw new DOMException('The operation timed out', 'TimeoutError')
    }) as unknown as typeof fetch
    expect(await createResendMailer(resendConfig(), fetcher).send(email(), 'k')).toEqual({
      kind: 'unknown',
      reason: 'timeout',
      httpStatus: null,
      message: 'Resend did not answer within 15 s',
    })
  })

  it('reports a network error as an unknown outcome', async () => {
    const fetcher = fakeFetch({ [RESEND_EMAILS_URL]: { error: 'connection reset' } })
    expect(await createResendMailer(resendConfig(), fetcher).send(email(), 'k')).toEqual({
      kind: 'unknown',
      reason: 'network',
      httpStatus: null,
      message: 'could not reach Resend: connection reset',
    })
  })

  it('refuses to call Resend without a key', async () => {
    const fetcher = fakeFetch({})
    const mailer = createResendMailer(resendConfig(''), fetcher)
    expect(mailer.isConfigured()).toBe(false)
    expect(await mailer.send(email(), 'k')).toMatchObject({
      kind: 'rejected',
      failureClass: 'config',
      code: 'missing_api_key',
      message: 'Resend API key is not configured',
    })
    expect(fetcher.calls).toHaveLength(0)
  })

  it('reads the quota headers of an accepted send', async () => {
    const { fetcher } = capture({
      status: 200,
      body: '{"id":"re_9"}',
      headers: { 'x-resend-daily-quota': '12', 'x-resend-monthly-quota': '340' },
    })
    expect(await createResendMailer(resendConfig(), fetcher).send(email(), 'k')).toEqual({
      kind: 'accepted',
      providerId: 're_9',
      quota: { daily: 12, monthly: 340 },
    })
  })

  it('classifies a rejection with the fixed reason phrase', async () => {
    const body = '{"statusCode":422,"message":"Invalid `to` field.","name":"validation_error"}'
    const { fetcher } = capture({ status: 422, body })
    expect(await createResendMailer(resendConfig(), fetcher).send(email(), 'k')).toEqual({
      kind: 'rejected',
      failureClass: 'invalid',
      httpStatus: 422,
      code: 'validation_error',
      message: `Resend responded 422 Unprocessable Entity: ${body}`,
      retryAfterMs: null,
      quotaScope: null,
    })
  })
})
