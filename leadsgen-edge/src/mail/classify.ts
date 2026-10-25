import type { FailureClass, MessageKind, ProviderResult } from '../contracts/mail'
import { firstOfNextUtcMonth, HOUR_MS, MINUTE_MS, nextUtcMidnight, SECOND_MS } from '../lib/time'

// Workers often leave statusText empty, so error texts use this fixed table (D14).
export const REASON_PHRASES: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  413: 'Payload Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
}

export const PROVIDER_BODY_MAX = 1000
const PROVIDER_CODE_MAX = 64

export function reasonPhrase(status: number, statusText = ''): string {
  return REASON_PHRASES[status] ?? statusText.trim()
}

export type ResendResponse = {
  status: number
  statusText?: string
  headers: Headers
  body: string
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function headerCount(headers: Headers, name: string): number | null {
  const value = headers.get(name)?.trim() ?? ''
  return /^\d+$/.test(value) ? Number(value) : null
}

function retryAfterMs(headers: Headers): number | null {
  const seconds = headers.get('retry-after')?.trim() ?? ''
  return /^\d+(\.\d+)?$/.test(seconds) ? Math.round(Number(seconds) * SECOND_MS) : null
}

function errorName(body: Record<string, unknown> | null): string | null {
  const name = body?.name
  return typeof name === 'string' && name !== '' ? name.slice(0, PROVIDER_CODE_MAX) : null
}

function statusLine(status: number, statusText: string | undefined): string {
  const reason = reasonPhrase(status, statusText)
  return reason === '' ? String(status) : `${status} ${reason}`
}

// Rust parity: "Resend responded <status> <reason>: <body>".
function respondedText(response: ResendResponse): string {
  const body = response.body.slice(0, PROVIDER_BODY_MAX)
  return `Resend responded ${statusLine(response.status, response.statusText)}: ${body}`
}

function rejected(
  response: ResendResponse,
  failureClass: Extract<ProviderResult, { kind: 'rejected' }>['failureClass'],
  code: string | null,
  extra: { retryAfterMs?: number | null; quotaScope?: 'daily' | 'monthly' | null } = {},
): ProviderResult {
  return {
    kind: 'rejected',
    failureClass,
    httpStatus: response.status,
    code,
    message: respondedText(response),
    retryAfterMs: extra.retryAfterMs ?? null,
    quotaScope: extra.quotaScope ?? null,
  }
}

export function classifyResendResponse(response: ResendResponse): ProviderResult {
  const { status } = response
  const body = parseObject(response.body)
  if (status >= 200 && status < 300) {
    const id = body?.id
    if (typeof id === 'string' && id !== '') {
      return {
        kind: 'accepted',
        providerId: id,
        quota: {
          daily: headerCount(response.headers, 'x-resend-daily-quota'),
          monthly: headerCount(response.headers, 'x-resend-monthly-quota'),
        },
      }
    }
    return {
      kind: 'unknown',
      reason: 'bad_response',
      httpStatus: status,
      message: `unexpected Resend response: ${response.body.slice(0, PROVIDER_BODY_MAX)}`,
    }
  }
  const code = errorName(body)
  if (status >= 500) {
    return {
      kind: 'unknown',
      reason: 'server_error',
      httpStatus: status,
      message: respondedText(response),
    }
  }
  if (status === 401 || status === 403) return rejected(response, 'config', code)
  if (status === 409) {
    if (code === 'concurrent_idempotent_requests') {
      return {
        kind: 'unknown',
        reason: 'in_flight',
        httpStatus: status,
        message: respondedText(response),
      }
    }
    // Any other conflict may concern an accepted key, so it keeps the generation and the reservation.
    return rejected(response, 'conflict', code)
  }
  if (status === 429) {
    if (code === 'daily_quota_exceeded')
      return rejected(response, 'quota', code, { quotaScope: 'daily' })
    if (code === 'monthly_quota_exceeded') {
      return rejected(response, 'quota', code, { quotaScope: 'monthly' })
    }
    return rejected(response, 'rate_limited', code, {
      retryAfterMs: retryAfterMs(response.headers),
    })
  }
  if (status >= 400) return rejected(response, 'invalid', code)
  return {
    kind: 'unknown',
    reason: 'bad_response',
    httpStatus: status,
    message: respondedText(response),
  }
}

export type RetryClass =
  | 'unknown'
  | 'in_flight'
  | 'rate_limited'
  | 'config'
  | 'quota_daily'
  | 'quota_monthly'
  | 'daily_cap'
  | 'paused'

// For 'paused', retryAfterMs carries the time left until the pause ends.
export function retryDelayMs(
  cls: RetryClass,
  attempt: number,
  now: number,
  random: () => number,
  retryAfterMs: number | null,
): number {
  switch (cls) {
    case 'unknown':
      return Math.min(MINUTE_MS * 2 ** Math.max(0, attempt - 1), HOUR_MS) * (0.5 + random() / 2)
    case 'in_flight':
      return MINUTE_MS
    case 'rate_limited':
      return Math.max(retryAfterMs ?? 0, 2 * SECOND_MS) + random() * SECOND_MS
    case 'config':
      return 30 * MINUTE_MS + random() * MINUTE_MS
    case 'quota_daily':
      return nextUtcMidnight(now) - now + random() * 5 * MINUTE_MS
    case 'quota_monthly':
      return firstOfNextUtcMonth(now) - now + random() * 5 * MINUTE_MS
    case 'daily_cap':
      return nextUtcMidnight(now) - now + random() * 10 * MINUTE_MS
    case 'paused':
      return Math.max(0, retryAfterMs ?? 0) + random() * 5 * MINUTE_MS
  }
}

export type QueuedReason = 'unknown_outcome' | 'retry_scheduled' | 'mail_paused'

export type ProviderDecision =
  | { action: 'sent'; providerId: string }
  | {
      action: 'requeue'
      retry: RetryClass
      reason: QueuedReason
      countAttempt: boolean
      bumpGeneration: boolean
      release: boolean
      failureClass: FailureClass
      errorCode: string
    }
  | {
      action: 'fail'
      failureClass: FailureClass
      errorCode: string
      bumpGeneration: boolean
      release: boolean
    }

// Outreach and hunt keep the Rust single-attempt behaviour for definite rejections.
export function retriesDefiniteRejections(kind: MessageKind): boolean {
  return kind !== 'outreach' && kind !== 'hunt'
}

function rejectionCode(result: Extract<ProviderResult, { kind: 'rejected' }>): string {
  return result.code ?? `http_${result.httpStatus}`
}

// The 7.4 table: what a provider result means for the message, before attempts are checked.
export function decideProviderResult(result: ProviderResult, kind: MessageKind): ProviderDecision {
  if (result.kind === 'accepted') return { action: 'sent', providerId: result.providerId }
  if (result.kind === 'unknown') {
    const inFlight = result.reason === 'in_flight'
    return {
      action: 'requeue',
      retry: inFlight ? 'in_flight' : 'unknown',
      reason: 'unknown_outcome',
      countAttempt: true,
      bumpGeneration: false,
      release: false,
      failureClass: 'unknown',
      errorCode: result.reason,
    }
  }
  const errorCode = rejectionCode(result)
  const definite = { bumpGeneration: true, release: true, errorCode }
  switch (result.failureClass) {
    case 'invalid':
      return { action: 'fail', failureClass: 'invalid', ...definite }
    case 'conflict':
      return {
        action: 'fail',
        failureClass: 'conflict',
        errorCode,
        bumpGeneration: false,
        release: false,
      }
    case 'config':
      if (!retriesDefiniteRejections(kind))
        return { action: 'fail', failureClass: 'config', ...definite }
      return {
        action: 'requeue',
        retry: 'config',
        reason: 'mail_paused',
        countAttempt: true,
        failureClass: 'config',
        ...definite,
      }
    case 'rate_limited':
      if (!retriesDefiniteRejections(kind)) {
        return { action: 'fail', failureClass: 'rate_limited', ...definite }
      }
      return {
        action: 'requeue',
        retry: 'rate_limited',
        reason: 'retry_scheduled',
        countAttempt: false,
        failureClass: 'rate_limited',
        ...definite,
      }
    case 'quota':
      if (!retriesDefiniteRejections(kind))
        return { action: 'fail', failureClass: 'quota', ...definite }
      return {
        action: 'requeue',
        retry: result.quotaScope === 'monthly' ? 'quota_monthly' : 'quota_daily',
        reason: 'mail_paused',
        countAttempt: false,
        failureClass: 'quota',
        ...definite,
      }
  }
}

// A counted retry that would exceed max_attempts ends the message instead. An unknown outcome keeps
// its reservation and generation, because the provider may have accepted it.
export function withAttemptLimit(
  decision: ProviderDecision,
  attempts: number,
  maxAttempts: number,
): ProviderDecision {
  if (decision.action !== 'requeue' || !decision.countAttempt || attempts < maxAttempts) {
    return decision
  }
  if (decision.failureClass === 'unknown') {
    return {
      action: 'fail',
      failureClass: 'unknown',
      errorCode: 'attempts_exhausted',
      bumpGeneration: false,
      release: false,
    }
  }
  return {
    action: 'fail',
    failureClass: decision.failureClass,
    errorCode: decision.errorCode,
    bumpGeneration: decision.bumpGeneration,
    release: decision.release,
  }
}
