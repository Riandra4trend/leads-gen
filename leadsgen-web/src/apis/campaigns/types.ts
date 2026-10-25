import type { TAttachmentMeta } from '@/apis/attachments/types'
import type { TDeliveryStatus } from '@/apis/messages/types'
import type { TListResponse, TPageParams } from '@/types/pagination'
import type { TUserRef } from '@/types/user'

export type TCampaignStatus =
  'draft' | 'scheduled' | 'running' | 'paused' | 'completed' | 'canceled'

export type TRecipientStatus = 'pending' | 'queued' | 'sent' | 'failed' | 'skipped' | 'canceled'

export type TPausedReason = 'user' | 'complaint' | 'bounce_rate'

export type TCampaignCounts = {
  total: number
  pending: number
  queued: number
  sent: number
  failed: number
  skipped: number
  canceled: number
  delivered: number
  bounced: number
  complained: number
}

export type TCampaignSummary = {
  id: string
  name: string
  status: TCampaignStatus
  from_address: string
  from_name: string | null
  counts: TCampaignCounts
  start_at: string | null
  launched_at: string | null
  completed_at: string | null
  canceled_at: string | null
  paused_reason: TPausedReason | null
  created_by: TUserRef
  created_at: string
  updated_at: string
}

export type TCampaignEstimate = {
  remaining: number
  remaining_cap_today: number
  days_needed: number | null
}

export type TCampaign = TCampaignSummary & {
  reply_to: string | null
  subject_template: string
  body_template: string
  include_opt_out: boolean
  opt_out_text: string
  throttle_per_minute: number
  attachments: TAttachmentMeta[]
  variables: string[]
  test_sent_at: string | null
  last_error: string | null
  version: number
  estimate: TCampaignEstimate
}

export type TCampaignRecipient = {
  id: string
  position: number
  email: string
  name: string | null
  variables: Record<string, string>
  status: TRecipientStatus
  skip_reason: 'suppressed' | 'missing_variables' | null
  message_id: string | null
  delivery_status: TDeliveryStatus | null
  last_error: string | null
  updated_at: string
}

export type TRecipientUploadResult = {
  inserted: number
  duplicates: number
  suppressed: number
  invalid: { index: number; email: string; reason: string }[]
  total: number
}

export type TCampaignPreviewItem = {
  recipient_id: string
  to: string
  subject: string
  body_text: string
  missing_variables: string[]
}

export type TCampaignPreview = {
  data: TCampaignPreviewItem[]
  summary: { template_variables: string[]; missing: Record<string, number> }
}

export type TCampaignSort = 'created_at' | 'updated_at' | 'name'

export type TCampaignParams = TPageParams & {
  status?: TCampaignStatus
  sort?: TCampaignSort
}

export type TCampaignsResponse = TListResponse<TCampaignSummary>

export type TRecipientParams = Omit<TPageParams, 'order'> & { status?: TRecipientStatus }

export type TRecipientsResponse = TListResponse<TCampaignRecipient>

export type TCampaignContentInput = {
  from_address?: string
  from_name?: string | null
  reply_to?: string | null
  subject_template?: string
  body_template?: string
  include_opt_out?: boolean
  opt_out_text?: string
  throttle_per_minute?: number
  attachment_ids?: string[]
}

export type TCampaignInput = TCampaignContentInput & { name: string }

export type TCampaignUpdate = TCampaignContentInput & { name?: string; version: number }

export type TRecipientInput = {
  email: string
  name?: string | null
  variables?: Record<string, string>
}

export type TRecipientUploadMode = 'append' | 'replace'

export type TRecipientUpload = {
  mode: TRecipientUploadMode
  recipients: TRecipientInput[]
}

export type TPreviewInput = {
  recipient_ids?: string[]
  limit?: number
}

export type TCampaignTestInput = {
  to?: string
  recipient_id?: string
}

export type TLaunchInput = {
  version: number
  start_at?: string | null
  skip_missing?: boolean
}

export type TResumeInput = {
  acknowledge?: boolean
}

export type TMissingVariablesDetails = {
  variables: Record<string, number>
}
