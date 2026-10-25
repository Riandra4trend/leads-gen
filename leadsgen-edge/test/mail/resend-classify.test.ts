import { describe, expect, it } from 'vitest'
import type { MessageKind, ProviderResult } from '../../src/contracts/mail'
import {
  classifyResendResponse,
  decideProviderResult,
  reasonPhrase,
  retryDelayMs,
  withAttemptLimit,
  type ProviderDecision,
} from '../../src/mail/classify'

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return classifyResendResponse({
    status,
    statusText: '',
    headers: new Headers(headers),
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

function errorBody(status: number, name: string) {
  return { statusCode: status, message: `${name} happened`, name }
}

type Expected = {
  result: Partial<ProviderResult>
  retrying: Partial<ProviderDecision>
  outreach: Partial<ProviderDecision>
}

const keepAndRetry = (retry: string): Partial<ProviderDecision> => ({
  action: 'requeue',
  retry: retry as never,
  countAttempt: true,
  bumpGeneration: false,
  release: false,
  failureClass: 'unknown',
})

const failDefinite = (failureClass: string): Partial<ProviderDecision> => ({
  action: 'fail',
  failureClass: failureClass as never,
  bumpGeneration: true,
  release: true,
})

// One case per row of the 7.4 table: class, generation, reservation and next state per kind.
const ROWS: [string, ProviderResult, Expected][] = [
  [
    '2xx with an id',
    respond(200, { id: 're_1' }),
    {
      result: { kind: 'accepted', providerId: 're_1' },
      retrying: { action: 'sent', providerId: 're_1' },
      outreach: { action: 'sent', providerId: 're_1' },
    },
  ],
  [
    '2xx unparsable',
    respond(200, 'not json'),
    {
      result: { kind: 'unknown', reason: 'bad_response', httpStatus: 200 },
      retrying: keepAndRetry('unknown'),
      outreach: keepAndRetry('unknown'),
    },
  ],
  ...[400, 404, 405, 413, 415, 422, 418].map((status): [string, ProviderResult, Expected] => [
    `${status}`,
    respond(status, errorBody(status, 'validation_error')),
    {
      result: { kind: 'rejected', failureClass: 'invalid', httpStatus: status },
      retrying: failDefinite('invalid'),
      outreach: failDefinite('invalid'),
    },
  ]),
  ...[401, 403].map((status): [string, ProviderResult, Expected] => [
    `${status}`,
    respond(status, errorBody(status, 'validation_error')),
    {
      result: { kind: 'rejected', failureClass: 'config', httpStatus: status },
      retrying: {
        action: 'requeue',
        retry: 'config',
        reason: 'mail_paused',
        countAttempt: true,
        bumpGeneration: true,
        release: true,
        failureClass: 'config',
      },
      outreach: failDefinite('config'),
    },
  ]),
  [
    '409 invalid_idempotent_request',
    respond(409, errorBody(409, 'invalid_idempotent_request')),
    {
      result: { kind: 'rejected', failureClass: 'conflict', code: 'invalid_idempotent_request' },
      retrying: { action: 'fail', failureClass: 'conflict', bumpGeneration: false, release: false },
      outreach: { action: 'fail', failureClass: 'conflict', bumpGeneration: false, release: false },
    },
  ],
  [
    '409 concurrent_idempotent_requests',
    respond(409, errorBody(409, 'concurrent_idempotent_requests')),
    {
      result: { kind: 'unknown', reason: 'in_flight', httpStatus: 409 },
      retrying: keepAndRetry('in_flight'),
      outreach: keepAndRetry('in_flight'),
    },
  ],
  [
    '429 rate_limit_exceeded',
    respond(429, errorBody(429, 'rate_limit_exceeded'), { 'retry-after': '3' }),
    {
      result: { kind: 'rejected', failureClass: 'rate_limited', retryAfterMs: 3000 },
      retrying: {
        action: 'requeue',
        retry: 'rate_limited',
        reason: 'retry_scheduled',
        countAttempt: false,
        bumpGeneration: true,
        release: true,
      },
      outreach: failDefinite('rate_limited'),
    },
  ],
  [
    '429 daily_quota_exceeded',
    respond(429, errorBody(429, 'daily_quota_exceeded')),
    {
      result: { kind: 'rejected', failureClass: 'quota', quotaScope: 'daily' },
      retrying: {
        action: 'requeue',
        retry: 'quota_daily',
        reason: 'mail_paused',
        countAttempt: false,
        bumpGeneration: true,
        release: true,
      },
      outreach: failDefinite('quota'),
    },
  ],
  [
    '429 monthly_quota_exceeded',
    respond(429, errorBody(429, 'monthly_quota_exceeded')),
    {
      result: { kind: 'rejected', failureClass: 'quota', quotaScope: 'monthly' },
      retrying: {
        action: 'requeue',
        retry: 'quota_monthly',
        countAttempt: false,
        bumpGeneration: true,
        release: true,
      },
      outreach: failDefinite('quota'),
    },
  ],
  ...[500, 502, 503, 504].map((status): [string, ProviderResult, Expected] => [
    `${status}`,
    respond(status, 'upstream trouble'),
    {
      result: { kind: 'unknown', reason: 'server_error', httpStatus: status },
      retrying: keepAndRetry('unknown'),
      outreach: keepAndRetry('unknown'),
    },
  ]),
  ...(['network', 'timeout'] as const).map((reason): [string, ProviderResult, Expected] => [
    reason,
    { kind: 'unknown', reason, httpStatus: null, message: reason },
    {
      result: { kind: 'unknown', reason },
      retrying: keepAndRetry('unknown'),
      outreach: keepAndRetry('unknown'),
    },
  ]),
]

describe('classification table (7.4)', () => {
  it.each(ROWS)('%s', (_name, result, expected) => {
    expect(result).toMatchObject(expected.result)
    for (const kind of ['compose', 'reply', 'campaign', 'test'] as MessageKind[]) {
      expect(decideProviderResult(result, kind)).toMatchObject(expected.retrying)
    }
    for (const kind of ['outreach', 'hunt'] as MessageKind[]) {
      expect(decideProviderResult(result, kind)).toMatchObject(expected.outreach)
    }
  })

  it('treats an unknown 429 as a rate limit and an unknown 409 as a conflict', () => {
    expect(respond(429, 'slow down')).toMatchObject({
      kind: 'rejected',
      failureClass: 'rate_limited',
    })
    expect(respond(409, errorBody(409, 'something_else'))).toMatchObject({
      kind: 'rejected',
      failureClass: 'conflict',
    })
  })

  it('keeps the Rust error text and truncates the body to 1000 characters', () => {
    const result = respond(403, 'x'.repeat(1500))
    expect(result).toMatchObject({ kind: 'rejected', code: null })
    expect(result.kind === 'rejected' && result.message).toBe(
      `Resend responded 403 Forbidden: ${'x'.repeat(1000)}`,
    )
  })
})

describe('reason phrases', () => {
  it('uses the fixed table even when statusText is empty', () => {
    expect(reasonPhrase(400)).toBe('Bad Request')
    expect(reasonPhrase(401, '')).toBe('Unauthorized')
    expect(reasonPhrase(403, '')).toBe('Forbidden')
    expect(reasonPhrase(422, '')).toBe('Unprocessable Entity')
    expect(reasonPhrase(429, '')).toBe('Too Many Requests')
    expect(reasonPhrase(503, '')).toBe('Service Unavailable')
    expect(reasonPhrase(504, '')).toBe('Gateway Timeout')
    expect(reasonPhrase(418, " I'm a teapot ")).toBe("I'm a teapot")
    expect(reasonPhrase(418, '')).toBe('')
  })

  it('falls back to the bare status when no phrase is known', () => {
    const result = classifyResendResponse({
      status: 418,
      statusText: '',
      headers: new Headers(),
      body: 'teapot',
    })
    expect(result.kind === 'rejected' && result.message).toBe('Resend responded 418: teapot')
  })
})

describe('attempt limit', () => {
  const unknown: ProviderResult = {
    kind: 'unknown',
    reason: 'timeout',
    httpStatus: null,
    message: 't',
  }
  const config = respond(401, errorBody(401, 'validation_error'))

  it('fails an unknown outcome at max_attempts and keeps reservation and generation', () => {
    expect(withAttemptLimit(decideProviderResult(unknown, 'compose'), 6, 6)).toEqual({
      action: 'fail',
      failureClass: 'unknown',
      errorCode: 'attempts_exhausted',
      bumpGeneration: false,
      release: false,
    })
    expect(withAttemptLimit(decideProviderResult(unknown, 'compose'), 5, 6)).toMatchObject({
      action: 'requeue',
    })
  })

  it('fails a counted config retry at max_attempts with its own class', () => {
    expect(withAttemptLimit(decideProviderResult(config, 'compose'), 6, 6)).toMatchObject({
      action: 'fail',
      failureClass: 'config',
      bumpGeneration: true,
      release: true,
    })
  })

  it('never ends an uncounted retry', () => {
    const rateLimited = respond(429, errorBody(429, 'rate_limit_exceeded'))
    expect(withAttemptLimit(decideProviderResult(rateLimited, 'compose'), 9, 6)).toMatchObject({
      action: 'requeue',
      retry: 'rate_limited',
    })
  })
})

describe('retryDelayMs (7.7)', () => {
  const now = Date.UTC(2026, 9, 25, 9, 0, 0)
  const low = () => 0
  const high = () => 0.999999

  it('backs off unknown outcomes exponentially with jitter, capped at an hour', () => {
    expect(retryDelayMs('unknown', 1, now, low, null)).toBe(30_000)
    expect(Math.round(retryDelayMs('unknown', 1, now, high, null))).toBe(60_000)
    expect(retryDelayMs('unknown', 2, now, low, null)).toBe(60_000)
    expect(retryDelayMs('unknown', 6, now, low, null)).toBe(16 * 60_000)
    expect(retryDelayMs('unknown', 9, now, low, null)).toBe(30 * 60_000)
  })

  it('waits for in-flight requests, rate limits, config and quota resets', () => {
    expect(retryDelayMs('in_flight', 3, now, high, null)).toBe(60_000)
    expect(retryDelayMs('rate_limited', 1, now, low, 500)).toBe(2000)
    expect(retryDelayMs('rate_limited', 1, now, low, 7000)).toBe(7000)
    expect(retryDelayMs('config', 1, now, low, null)).toBe(30 * 60_000)
    expect(retryDelayMs('quota_daily', 1, now, low, null)).toBe(15 * 3_600_000)
    expect(retryDelayMs('quota_monthly', 1, now, low, null)).toBe(Date.UTC(2026, 10, 1) - now)
    expect(retryDelayMs('daily_cap', 1, now, low, null)).toBe(15 * 3_600_000)
    expect(retryDelayMs('daily_cap', 1, now, high, null)).toBeLessThan(15 * 3_600_000 + 600_000)
    expect(retryDelayMs('paused', 1, now, low, 120_000)).toBe(120_000)
  })
})
