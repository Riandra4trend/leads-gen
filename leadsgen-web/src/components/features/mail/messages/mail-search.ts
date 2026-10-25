import { z } from 'zod'

export const MESSAGE_KINDS = ['compose', 'reply', 'campaign', 'test', 'outreach', 'hunt'] as const

export const SENT_TABS = ['sent', 'outbox', 'failed'] as const

const pageKeys = {
  q: z.string().optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
}

export const draftsSearchSchema = z.object(pageKeys)

export const scheduledSearchSchema = z.object({
  ...pageKeys,
  id: z.string().optional(),
})

export const sentSearchSchema = z.object({
  tab: z.enum(SENT_TABS).optional(),
  kind: z.enum(MESSAGE_KINDS).optional(),
  ...pageKeys,
  id: z.string().optional(),
})

export type TDraftsSearch = z.infer<typeof draftsSearchSchema>
export type TScheduledSearch = z.infer<typeof scheduledSearchSchema>
export type TSentSearch = z.infer<typeof sentSearchSchema>
export type TMessageListSearch = TSentSearch
export type TSentTab = (typeof SENT_TABS)[number]
