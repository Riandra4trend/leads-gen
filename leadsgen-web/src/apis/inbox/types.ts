import type { TThreadItem } from '@/apis/messages/types'
import type { TListResponse, TPageParams } from '@/types/pagination'

export type TParseStatus = 'pending' | 'parsed' | 'headers_only' | 'failed'

export type TForwardStatus =
  'pending' | 'forwarded' | 'failed' | 'not_configured' | 'not_forwardable'

export type TInboundSummary = {
  id: string
  received_at: string
  envelope_from: string
  envelope_to: string
  from_address: string | null
  from_name: string | null
  subject: string
  snippet: string
  is_read: boolean
  archived: boolean
  replied: boolean
  attachment_count: number
  parse_status: TParseStatus
  forward_status: TForwardStatus
  thread_key: string
}

export type TNotStoredReason = 'too_large' | 'count_limit' | 'kv_budget' | 'kv_error' | 'expired'

export type TInboundAttachment = {
  position: number
  filename: string
  content_type: string
  size_bytes: number
  content_id: string | null
  disposition: 'attachment' | 'inline'
  stored: boolean
  not_stored_reason: TNotStoredReason | null
}

export type TInbound = TInboundSummary & {
  to: string[]
  cc: string[]
  reply_to: string | null
  date_header: string | null
  message_id_header: string | null
  in_reply_to: string | null
  references: string[]
  auth_results: string | null
  text_body: string | null
  html_body: string | null
  text_truncated: boolean
  html_omitted: boolean
  raw_size: number
  parse_error: string | null
  forward_error: string | null
  attachments: TInboundAttachment[]
  thread: TThreadItem[]
}

export type TInboxView = 'inbox' | 'unread' | 'archived' | 'all'

export type TInboxParams = Omit<TPageParams, 'order'> & {
  view?: TInboxView
  to?: string
}

export type TInboxResponse = TListResponse<TInboundSummary>

export type TInboundUpdate = {
  is_read?: boolean
  archived?: boolean
}

export type TReplyMode = 'reply' | 'reply_all'
