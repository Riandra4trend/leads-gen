import { z } from 'zod'

export const INBOX_VIEWS = ['inbox', 'unread', 'archived', 'all'] as const

export const inboxSearchSchema = z.object({
  view: z.enum(INBOX_VIEWS).optional(),
  q: z.string().optional(),
  to: z.string().optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  id: z.string().optional(),
})

export type TInboxSearch = z.infer<typeof inboxSearchSchema>
export type TInboxViewValue = (typeof INBOX_VIEWS)[number]
