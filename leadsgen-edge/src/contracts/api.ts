export type TUserRef = { id: string; email: string; name: string | null } | null
export type TAttachmentMeta = {
  id: string
  filename: string
  content_type: string
  size_bytes: number
}

export type TCapability =
  | 'auth'
  | 'mail'
  | 'inbox'
  | 'campaigns'
  | 'templates'
  | 'suppressions'
  | 'activity'
  | 'profile'
  | 'hunt_control'

export type TQuotaSummary = {
  day: string
  sent_today: number
  daily_cap: number
  remaining: number
  outreach_sent_today: number
  outreach_daily_limit: number
  resets_at: string
  paused_until: string | null
  pause_reason: 'config_error' | 'quota_exhausted' | null
}

export type TIdentityOption = {
  id: string
  address: string
  display_name: string | null
  is_default: boolean
}

// The counters each tick step recorded (scheduler_state.last_tick_summary_json, 7.15).
export type TTickSummary = {
  steps: Record<string, Record<string, number>>
  errors: { step: string; message: string }[]
}

export type TSystemSummary = {
  scheduler_healthy: boolean
  last_tick_at: string | null
  provider_health: 'ok' | 'config_error' | 'quota_exhausted'
  provider_detail: string | null
  // Null before the first tick or when the stored summary is unreadable.
  last_tick_summary?: TTickSummary | null
}

export type TSettings = {
  mailer_provider: string
  mailer_configured: boolean
  sender: string
  resume_loaded: boolean
  hunt_running: boolean
  capabilities?: TCapability[]
  user?: { id: string; email: string; name: string | null }
  quota?: TQuotaSummary
  sender_domains?: string[]
  identities?: TIdentityOption[]
  system?: TSystemSummary
}

export type THighlight = { text: string; keywords: string[]; pinned: boolean }

export type TProfile = {
  applicant: {
    name: string
    email: string
    portfolio: string | null
    max_highlights: number
    highlights: THighlight[]
  }
  template: { subject: string; body: string }
  outreach: { daily_limit: number; min_delay_secs: number; max_delay_secs: number }
  sender: { address: string; name: string | null }
  resume: (TAttachmentMeta & { uploaded_at: string }) | null
  variables: string[]
  version: number
  updated_at: string | null
  updated_by: TUserRef
}

export type TIdentity = {
  id: string
  address: string
  display_name: string | null
  signature: string
  is_default: boolean
  created_at: string
  updated_at: string
}

export type TMailConfig = {
  daily_send_cap: number | null
  effective_daily_send_cap: number
  default_daily_send_cap: number
  max: 100
  version: number
}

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

export type TQuota = TQuotaSummary & {
  by_kind: Record<TMessageKind, number>
  provider_detail: string | null
  kv: { writes_today: number; upload_ceiling: number; inbound_ceiling: number }
}

export type TMailCounts = {
  inbox_unread: number
  drafts: number
  scheduled: number
  outbox: number
  failed: number
}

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

export type TDispatch = { state: 'sent' | 'queued' | 'scheduled' | 'failed'; detail: string | null }
export type TSendResult = { message: TMessage; dispatch: TDispatch }

export type TTemplate = {
  id: string
  name: string
  subject: string
  body: string
  variables: string[]
  version: number
  created_by: TUserRef
  updated_by: TUserRef
  created_at: string
  updated_at: string
}

export type TSuppression = {
  address: string
  reason: 'manual' | 'bounce' | 'complaint' | 'provider'
  detail: string | null
  source_message_id: string | null
  created_by: TUserRef
  created_at: string
}

export type TCampaignStatus =
  'draft' | 'scheduled' | 'running' | 'paused' | 'completed' | 'canceled'
export type TRecipientStatus = 'pending' | 'queued' | 'sent' | 'failed' | 'skipped' | 'canceled'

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
  paused_reason: 'user' | 'complaint' | 'bounce_rate' | null
  created_by: TUserRef
  created_at: string
  updated_at: string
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
  estimate: { remaining: number; remaining_cap_today: number; days_needed: number | null }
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

export type TCampaignPreview = {
  data: {
    recipient_id: string
    to: string
    subject: string
    body_text: string
    missing_variables: string[]
  }[]
  summary: { template_variables: string[]; missing: Record<string, number> }
}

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
  parse_status: 'pending' | 'parsed' | 'headers_only' | 'failed'
  forward_status: 'pending' | 'forwarded' | 'failed' | 'not_configured' | 'not_forwardable'
  thread_key: string
}

export type TInboundAttachment = {
  position: number
  filename: string
  content_type: string
  size_bytes: number
  content_id: string | null
  disposition: 'attachment' | 'inline'
  stored: boolean
  not_stored_reason: 'too_large' | 'count_limit' | 'kv_budget' | 'kv_error' | 'expired' | null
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

export type TActivity = {
  id: number
  at: string
  action: string
  category: string
  summary: string
  actor_type: 'user' | 'system' | 'webhook'
  actor: TUserRef
  subject_type: string | null
  subject_id: string | null
  detail: Record<string, unknown> | null
}
