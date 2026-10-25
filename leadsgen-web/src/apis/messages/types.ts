import type { TAttachmentMeta } from '@/apis/attachments/types'
import type { TListResponse, TPageParams } from '@/types/pagination'
import type { TUserRef } from '@/types/user'

export type TMessageKind = 'compose' | 'reply' | 'campaign' | 'test' | 'outreach' | 'hunt'

export type TMessageStatus =
  'draft' | 'scheduled' | 'queued' | 'sending' | 'sent' | 'failed' | 'canceled'

export type TDeliveryStatus =
  'delayed' | 'delivered' | 'bounced' | 'complained' | 'failed' | 'suppressed'

export type TFailureClass =
  | 'invalid'
  | 'config'
  | 'quota'
  | 'rate_limited'
  | 'conflict'
  | 'unknown'
  | 'suppressed'
  | 'expired'

export type TMessageSummary = {
  id: string
  kind: TMessageKind
  status: TMessageStatus
  delivery_status: TDeliveryStatus | null
  from_address: string
  from_name: string | null
  to: string[]
  cc_count: number
  bcc_count: number
  subject: string
  snippet: string
  attachment_count: number
  scheduled_at: string | null
  next_attempt_at: string | null
  sent_at: string | null
  failed_at: string | null
  attempts: number
  failure_class: TFailureClass | null
  error_code: string | null
  last_error: string | null
  campaign: { id: string; name: string } | null
  yc_slug: string | null
  created_by: TUserRef
  created_at: string
  updated_at: string
  version: number
}

export type TThreadItem = {
  type: 'inbound' | 'outbound'
  id: string
  at: string
  from: string | null
  subject: string
  status: TMessageStatus | null
}

export type TMessage = TMessageSummary & {
  cc: string[]
  bcc: string[]
  reply_to: string | null
  body_text: string
  attachments: TAttachmentMeta[]
  in_reply_to: string | null
  references: string | null
  thread_key: string | null
  reply_to_inbound_id: string | null
  max_attempts: number
  provider_id: string | null
  delivery_detail: string | null
  delivery_updated_at: string | null
  canceled_at: string | null
  thread: TThreadItem[]
}

export type TDraftInput = {
  from_address?: string
  from_name?: string | null
  reply_to?: string | null
  to?: string[]
  cc?: string[]
  bcc?: string[]
  subject?: string
  body_text?: string
  attachment_ids?: string[]
}

export type TDraftUpdate = TDraftInput & { version: number }

export type TDispatch = {
  state: 'sent' | 'queued' | 'scheduled' | 'failed'
  detail: string | null
}

export type TSendResult = {
  message: TMessage
  dispatch: TDispatch
}

export type TSendInput = {
  version: number
  scheduled_at?: string | null
}

export type TCancelInput = {
  to_draft?: boolean
}

export type TMailCounts = {
  inbox_unread: number
  drafts: number
  scheduled: number
  outbox: number
  failed: number
}

export type TDailyCapDetails = {
  sent_today: number
  daily_cap: number
  resets_at: string
}

export type TMessageBox = 'drafts' | 'scheduled' | 'outbox' | 'sent' | 'failed' | 'canceled' | 'all'

export type TMessageSort =
  'updated_at' | 'created_at' | 'scheduled_at' | 'sent_at' | 'next_attempt_at'

export type TMessageParams = TPageParams & {
  box?: TMessageBox
  kind?: TMessageKind
  campaign_id?: string
  sort?: TMessageSort
}

export type TMessagesResponse = TListResponse<TMessageSummary>
