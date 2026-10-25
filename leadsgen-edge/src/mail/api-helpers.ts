import { z } from 'zod'
import type { TUserRef } from '../contracts/api'
import type { AppContext } from '../contracts/http'
import type { BaseDeps } from '../deps'
import { apiError } from '../lib/errors'
import { queryUsize } from '../lib/http'

// Request bodies that may carry a 200,000-character text (drafts, templates) need more than 256 KiB.
export const LARGE_BODY_LIMIT = 1024 * 1024

export const blankAsAbsent = (value: unknown) => (value === '' ? undefined : value)

export const pageQuery = {
  page: queryUsize.optional(),
  per_page: queryUsize.optional(),
}

export const orderQuery = z.preprocess(blankAsAbsent, z.enum(['asc', 'desc']).default('desc'))

export const searchQuery = z.preprocess(
  blankAsAbsent,
  z
    .string()
    .max(200)
    .transform((value) => value.trim())
    .optional(),
)

export function pathParam(c: AppContext, name: string): string {
  const value = c.req.param(name)
  if (value === undefined || value === '') throw apiError('not_found', 'not found')
  return value
}

// LIKE '%q%' ESCAPE '\' after escaping the wildcards (6.0.3); null when there is nothing to match.
export function likePattern(q: string | undefined): string | null {
  if (q === undefined || q === '') return null
  return `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
}

export function userRef(id: string | null, email: string | null, name: string | null): TUserRef {
  return id === null || email === null ? null : { id, email, name }
}

export function displayName(user: { email: string; name: string | null }): string {
  return user.name?.trim() || user.email
}

// MAILER=log is always ready; Resend needs its key (3.2).
export function mailerReady(deps: Pick<BaseDeps, 'config' | 'mailer'>): boolean {
  return deps.config.mailerConfigured && deps.mailer.isConfigured()
}

export function notFound(what: string): never {
  throw apiError('not_found', `${what} not found`)
}
