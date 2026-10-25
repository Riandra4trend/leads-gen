import { z } from 'zod'

export const CAMPAIGN_STATUSES = [
  'draft',
  'scheduled',
  'running',
  'paused',
  'completed',
  'canceled',
] as const

export const RECIPIENT_STATUSES = [
  'pending',
  'queued',
  'sent',
  'failed',
  'skipped',
  'canceled',
] as const

export const CAMPAIGN_STEPS = ['content', 'recipients', 'review'] as const

export const campaignsSearchSchema = z.object({
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  q: z.string().optional(),
  sort: z.enum(['created_at', 'updated_at', 'name']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
})

export const campaignSearchSchema = z.object({
  step: z.enum(CAMPAIGN_STEPS).optional(),
  rstatus: z.enum(RECIPIENT_STATUSES).optional(),
  rq: z.string().optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  row: z.string().optional(),
})

export type TCampaignsSearch = z.infer<typeof campaignsSearchSchema>
export type TCampaignSearch = z.infer<typeof campaignSearchSchema>
export type TCampaignStep = (typeof CAMPAIGN_STEPS)[number]
