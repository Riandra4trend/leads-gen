import type { AppContext } from '../contracts/http'
import { ApiError, LegacyError, toLegacyRepositoryError } from '../lib/errors'
import type { RequestMeta } from './audit'

type Handler = (c: AppContext) => Promise<Response>

// The error boundary renders a LegacyError as Rust's `{"error"}` body. Anything unexpected on a
// legacy route (in practice a D1 failure) becomes `repository error: ...` (500), as in Rust.
export function legacyHandler(handler: Handler): Handler {
  return async (c) => {
    try {
      return await handler(c)
    } catch (error) {
      if (error instanceof LegacyError || error instanceof ApiError) throw error
      c.var.deps.log.error('leads.repository_error', { error, path: new URL(c.req.url).pathname })
      throw toLegacyRepositoryError(error)
    }
  }
}

export function requestMeta(c: AppContext): RequestMeta {
  return { at: c.var.deps.clock.now(), ip: c.var.clientIp, requestId: c.var.requestId }
}
