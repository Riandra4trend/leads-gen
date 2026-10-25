import { z } from 'zod'
import { blankAsAbsent, orderQuery, pageQuery, searchQuery } from './api-helpers'
import { MESSAGE_KINDS } from './kinds'

// Drafts are lenient (types and lengths only); the full rules run on send (6.2.7).
const recipientList = z.array(z.string().max(320)).max(50)

export const MAX_ATTACHMENTS = 5

export const draftInputSchema = z.object({
  from_address: z.string().max(254).optional(),
  from_name: z.string().max(200).nullable().optional(),
  reply_to: z.string().max(254).nullable().optional(),
  to: recipientList.optional(),
  cc: recipientList.optional(),
  bcc: recipientList.optional(),
  subject: z.string().max(998).optional(),
  body_text: z.string().max(200_000).optional(),
  attachment_ids: z.array(z.string().min(1).max(64)).max(MAX_ATTACHMENTS).optional(),
})

export type DraftInput = z.infer<typeof draftInputSchema>

export const draftUpdateSchema = draftInputSchema.extend({ version: z.number().int().min(1) })

export const sendSchema = z.object({
  version: z.number().int().min(1),
  scheduled_at: z.iso.datetime({ offset: true }).nullable().optional(),
})

export const cancelSchema = z.object({ to_draft: z.boolean().optional() })

export const emptyBodySchema = z.object({})

export const replySchema = z.object({ mode: z.enum(['reply', 'reply_all']) })

export const MESSAGE_BOXES = [
  'drafts',
  'scheduled',
  'outbox',
  'sent',
  'failed',
  'canceled',
  'all',
] as const
export type MessageBox = (typeof MESSAGE_BOXES)[number]

export const MESSAGE_SORTS = [
  'updated_at',
  'created_at',
  'scheduled_at',
  'sent_at',
  'next_attempt_at',
] as const

export const messageListQuerySchema = z.object({
  box: z.preprocess(blankAsAbsent, z.enum(MESSAGE_BOXES).default('all')),
  kind: z.preprocess(blankAsAbsent, z.enum(MESSAGE_KINDS).optional()),
  campaign_id: z.preprocess(blankAsAbsent, z.string().max(64).optional()),
  q: searchQuery,
  sort: z.preprocess(blankAsAbsent, z.enum(MESSAGE_SORTS).default('updated_at')),
  order: orderQuery,
  ...pageQuery,
})
