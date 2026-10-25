import { z } from 'zod'
import { queryBool, queryUsize } from '../lib/http'
import type { EmailPreview, Startup } from './types'

// zod mirrors of the serde types behind the legacy endpoints: required fields are required, Option
// fields accept null or absence, #[serde(default)] fields accept absence (null is still an error),
// integers must be non-negative, and unknown fields are ignored.

function missing(field: string): { error: z.core.$ZodErrorMap } {
  return {
    error: (issue) => (issue.input === undefined ? `missing field \`${field}\`` : undefined),
  }
}

const optionalText = z
  .string()
  .nullable()
  .optional()
  .transform((value) => value ?? null)

const startupShape = {
  slug: z.string(missing('slug')),
  name: z.string(missing('name')),
  website: optionalText,
  batch: z.string(missing('batch')),
  team_size: z
    .number()
    .int()
    .min(0)
    .max(4_294_967_295)
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  industries: z.array(z.string(), missing('industries')),
  one_liner: z.string(missing('one_liner')),
  tags: z
    .array(z.string())
    .optional()
    .transform((value) => value ?? []),
  description: z
    .string()
    .optional()
    .transform((value) => value ?? ''),
}

const emailPreviewShape = {
  to: z.string(missing('to')),
  subject: z.string(missing('subject')),
  body: z.string(missing('body')),
}

export const startupSchema: z.ZodType<Startup> = z.object(startupShape)

export const emailPreviewSchema: z.ZodType<EmailPreview> = z.object(emailPreviewShape)

export const startupRequestSchema = z.object({
  startup: z.object(startupShape, missing('startup')),
})

export const sendRequestSchema = z.object({
  startup: z.object(startupShape, missing('startup')),
  email: z.object(emailPreviewShape, missing('email')),
})

export const huntRequestSchema = z.object({
  batch: z.string(missing('batch')),
  size: optionalText,
  industry: optionalText,
  limit: z
    .number()
    .int()
    .min(0)
    .nullable()
    .optional()
    .transform((value) => value ?? null),
  dry_run: z.boolean(missing('dry_run')),
})

export type HuntRequest = z.infer<typeof huntRequestSchema>

const queryText = z.string().optional()

export const exploreQuerySchema = z.object({
  batch: z.string(missing('batch')),
  size: queryText,
  industry: queryText,
  q: queryText,
  hide_contacted: queryBool.optional(),
  sort: queryText,
  order: queryText,
  page: queryUsize.optional(),
  per_page: queryUsize.optional(),
})

export const applicationsQuerySchema = z.object({
  status: queryText,
  q: queryText,
  sort: queryText,
  order: queryText,
  page: queryUsize.optional(),
  per_page: queryUsize.optional(),
})

export const resetQuerySchema = z.object({ slug: queryText })

export const resumeQuerySchema = z.object({
  filename: z.string(missing('filename')).min(1).max(1024),
  content_type: z.string().max(255).optional(),
})

export const emptyBodySchema = z.object({})
