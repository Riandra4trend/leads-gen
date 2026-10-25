import { z } from 'zod'
import type { TCampaignStatus, TRecipientStatus } from '../contracts/api'
import { blankAsAbsent, orderQuery, pageQuery, searchQuery } from './api-helpers'

export const CAMPAIGN_ATTACHMENTS_MAX = 3
export const CAMPAIGN_RECIPIENTS_MAX = 500
export const RECIPIENT_VARIABLES_MAX = 30
export const PREVIEW_LIMIT_MAX = 10
export const PREVIEW_LIMIT_DEFAULT = 5

export const CAMPAIGN_STATUSES = [
  'draft',
  'scheduled',
  'running',
  'paused',
  'completed',
  'canceled',
] as const satisfies readonly TCampaignStatus[]

export const RECIPIENT_STATUSES = [
  'pending',
  'queued',
  'sent',
  'failed',
  'skipped',
  'canceled',
] as const satisfies readonly TRecipientStatus[]

const nameField = z
  .string()
  .transform((value) => value.trim())
  .pipe(z.string().min(1, 'must not be blank').max(120))

// Content stays lenient until launch, like a message draft; the launch checks the sender and the text.
const contentFields = {
  from_address: z.string().max(254).optional(),
  from_name: z.string().max(200).nullable().optional(),
  reply_to: z.string().max(320).nullable().optional(),
  subject_template: z.string().max(998).optional(),
  body_template: z.string().max(100_000).optional(),
  include_opt_out: z.boolean().optional(),
  opt_out_text: z.string().max(500).optional(),
  throttle_per_minute: z.number().int().min(1).max(5).optional(),
  attachment_ids: z.array(z.string().min(1).max(64)).max(CAMPAIGN_ATTACHMENTS_MAX).optional(),
}

export const campaignCreateSchema = z.object({ name: nameField, ...contentFields })
export type CampaignCreateInput = z.infer<typeof campaignCreateSchema>

// PUT changes only the fields present, so the name may be left out too.
export const campaignUpdateSchema = z.object({
  name: nameField.optional(),
  ...contentFields,
  version: z.number().int().min(1),
})
export type CampaignUpdateInput = z.infer<typeof campaignUpdateSchema>

const variableValue = z
  .union([z.string(), z.number(), z.boolean(), z.null()])
  .transform((value) => (value === null ? '' : String(value)))

export const recipientInputSchema = z.object({
  email: z.string().max(1000),
  name: z.string().max(1000).nullable().optional(),
  variables: z.record(z.string().max(200), variableValue).optional(),
})
export type RecipientInput = z.infer<typeof recipientInputSchema>

export const recipientUploadSchema = z.object({
  mode: z.enum(['append', 'replace']),
  recipients: z.array(recipientInputSchema).max(CAMPAIGN_RECIPIENTS_MAX),
})

export const previewSchema = z.object({
  recipient_ids: z.array(z.string().min(1).max(64)).max(PREVIEW_LIMIT_MAX).optional(),
  limit: z.number().int().min(1).max(PREVIEW_LIMIT_MAX).optional(),
})

export const testSendSchema = z.object({
  to: z.string().max(320).optional(),
  recipient_id: z.string().min(1).max(64).optional(),
})

export const launchSchema = z.object({
  version: z.number().int().min(1),
  start_at: z.iso.datetime({ offset: true }).nullable().optional(),
  skip_missing: z.boolean().optional(),
})

export const resumeSchema = z.object({ acknowledge: z.boolean().optional() })

export const campaignListQuerySchema = z.object({
  status: z.preprocess(blankAsAbsent, z.enum(CAMPAIGN_STATUSES).optional()),
  q: searchQuery,
  sort: z.preprocess(
    blankAsAbsent,
    z.enum(['created_at', 'updated_at', 'name']).default('created_at'),
  ),
  order: orderQuery,
  ...pageQuery,
})

export const recipientListQuerySchema = z.object({
  status: z.preprocess(blankAsAbsent, z.enum(RECIPIENT_STATUSES).optional()),
  q: searchQuery,
  ...pageQuery,
})
