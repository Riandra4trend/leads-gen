import type { ContentfulStatusCode } from 'hono/utils/http-status'

export type ErrorStatus = ContentfulStatusCode

export class LegacyError extends Error {
  readonly status: ErrorStatus

  constructor(status: ErrorStatus, message: string) {
    super(message)
    this.name = 'LegacyError'
    this.status = status
  }
}

export const legacy = {
  invalidInput: (message: string) => new LegacyError(400, `invalid input: ${message}`),
  directory: (message: string) => new LegacyError(502, `startup directory error: ${message}`),
  scraping: (message: string) => new LegacyError(502, `scraping error: ${message}`),
  mailer: (message: string) => new LegacyError(502, `mailer error: ${message}`),
  repository: (message: string) => new LegacyError(500, `repository error: ${message}`),
  plain: (status: ErrorStatus, message: string) => new LegacyError(status, message),
}

export type ApiErrorCode =
  | 'validation_failed'
  | 'suppressed_recipient'
  | 'invalid_credentials'
  | 'unauthenticated'
  | 'csrf_rejected'
  | 'not_found'
  | 'method_not_allowed'
  | 'version_conflict'
  | 'invalid_state'
  | 'duplicate'
  | 'daily_cap_reached'
  | 'payload_too_large'
  | 'unsupported_media_type'
  | 'missing_variables'
  | 'rate_limited'
  | 'storage_budget_exhausted'
  | 'provider_error'
  | 'not_configured'
  | 'internal'

export const STATUS_OF: Record<ApiErrorCode, ErrorStatus> = {
  validation_failed: 400,
  suppressed_recipient: 400,
  invalid_credentials: 400,
  unauthenticated: 401,
  csrf_rejected: 403,
  not_found: 404,
  method_not_allowed: 405,
  version_conflict: 409,
  invalid_state: 409,
  duplicate: 409,
  daily_cap_reached: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  missing_variables: 422,
  rate_limited: 429,
  storage_budget_exhausted: 429,
  provider_error: 502,
  not_configured: 503,
  internal: 500,
}

export type ApiErrorBody = { error: string; code: ApiErrorCode; details?: Record<string, unknown> }

export class ApiError extends Error {
  readonly status: ErrorStatus
  readonly code: ApiErrorCode
  readonly details: Record<string, unknown> | undefined
  readonly headers: Record<string, string>

  constructor(
    status: ErrorStatus,
    code: ApiErrorCode,
    message: string,
    details?: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
    this.headers = headers
  }

  body(): ApiErrorBody {
    return this.details === undefined
      ? { error: this.message, code: this.code }
      : { error: this.message, code: this.code, details: this.details }
  }
}

export function apiError(
  code: ApiErrorCode,
  message: string,
  details?: Record<string, unknown>,
  headers?: Record<string, string>,
): ApiError {
  return new ApiError(STATUS_OF[code], code, message, details, headers)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function toLegacyRepositoryError(error: unknown): LegacyError {
  return error instanceof LegacyError ? error : legacy.repository(errorMessage(error))
}
