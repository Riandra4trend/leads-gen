import type { AppConfig } from '../config'
import type { Mailer, OutboundEmail, ProviderResult } from '../contracts/mail'
import { errorMessage } from '../lib/errors'
import { classifyResendResponse, PROVIDER_BODY_MAX } from './classify'

export const RESEND_EMAILS_URL = 'https://api.resend.com/emails'
// Resend answers 403 to requests without a User-Agent.
export const RESEND_USER_AGENT = 'leadsgen-edge/1.0 (+https://sales.weaveward.com)'
export const RESEND_TIMEOUT_MS = 15_000

// Base64 needs no JSON escaping, so megabytes of attachment text are spliced in without a
// JSON.stringify pass. Content that could break out of the string literal is escaped properly.
function base64Literal(content: string): string {
  return content.includes('"') || content.includes('\\') ? JSON.stringify(content) : `"${content}"`
}

export function resendRequestBody(email: OutboundEmail): string {
  const envelope: Record<string, unknown> = { from: email.from, to: email.to }
  if (email.cc.length > 0) envelope.cc = email.cc
  if (email.bcc.length > 0) envelope.bcc = email.bcc
  if (email.replyTo !== null) envelope.reply_to = email.replyTo
  envelope.subject = email.subject
  envelope.text = email.text
  if (Object.keys(email.headers).length > 0) envelope.headers = email.headers
  if (email.tags.length > 0) envelope.tags = email.tags
  const json = JSON.stringify(envelope)
  if (email.attachments.length === 0) return json
  const attachments = email.attachments
    .map(
      (attachment) =>
        `{"filename":${JSON.stringify(attachment.filename)},"content":${base64Literal(attachment.contentBase64)}}`,
    )
    .join(',')
  return `${json.slice(0, -1)},"attachments":[${attachments}]}`
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name
  return name === 'TimeoutError' || name === 'AbortError'
}

function transportFailure(error: unknown): ProviderResult {
  if (isTimeout(error)) {
    return {
      kind: 'unknown',
      reason: 'timeout',
      httpStatus: null,
      message: `Resend did not answer within ${RESEND_TIMEOUT_MS / 1000} s`,
    }
  }
  return {
    kind: 'unknown',
    reason: 'network',
    httpStatus: null,
    message: `could not reach Resend: ${errorMessage(error)}`.slice(0, PROVIDER_BODY_MAX),
  }
}

const MISSING_KEY: ProviderResult = {
  kind: 'rejected',
  failureClass: 'config',
  httpStatus: 0,
  code: 'missing_api_key',
  message: 'Resend API key is not configured',
  retryAfterMs: null,
  quotaScope: null,
}

export function createResendMailer(config: AppConfig, fetcher: typeof fetch): Mailer {
  return {
    providerName: 'Resend',
    isConfigured: () => config.resendApiKey !== null,
    send: async (email, idempotencyKey) => {
      const apiKey = config.resendApiKey
      if (apiKey === null) return MISSING_KEY
      let response: Response
      try {
        response = await fetcher(RESEND_EMAILS_URL, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': RESEND_USER_AGENT,
            'Idempotency-Key': idempotencyKey,
          },
          body: resendRequestBody(email),
          signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
        })
      } catch (error) {
        return transportFailure(error)
      }
      let body = ''
      try {
        body = await response.text()
      } catch (error) {
        // An unreadable 2xx may still be an accepted send; a 4xx status is definite on its own.
        if (response.ok || response.status >= 500) return transportFailure(error)
      }
      return classifyResendResponse({
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body,
      })
    },
  }
}
