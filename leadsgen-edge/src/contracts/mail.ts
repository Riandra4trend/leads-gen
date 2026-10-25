import type { Budget } from '../lib/budget'

export type MessageKind = 'compose' | 'reply' | 'campaign' | 'test' | 'outreach' | 'hunt'
export type MessageStatus =
  'draft' | 'scheduled' | 'queued' | 'sending' | 'sent' | 'failed' | 'canceled'
export type FailureClass =
  | 'invalid'
  | 'config'
  | 'quota'
  | 'rate_limited'
  | 'conflict'
  | 'unknown'
  | 'suppressed'
  | 'expired'

export type OutboundEmail = {
  from: string
  to: string[]
  cc: string[]
  bcc: string[]
  replyTo: string | null
  subject: string
  text: string
  headers: Record<string, string>
  attachments: { filename: string; contentBase64: string }[]
  tags: { name: string; value: string }[]
}

export type ProviderResult =
  | {
      kind: 'accepted'
      providerId: string
      quota: { daily: number | null; monthly: number | null }
    }
  | {
      kind: 'rejected'
      failureClass: 'invalid' | 'config' | 'quota' | 'rate_limited' | 'conflict'
      httpStatus: number
      code: string | null
      message: string
      retryAfterMs: number | null
      quotaScope: 'daily' | 'monthly' | null
    }
  | {
      kind: 'unknown'
      reason: 'timeout' | 'network' | 'server_error' | 'bad_response' | 'in_flight'
      httpStatus: number | null
      message: string
    }

export type Mailer = {
  readonly providerName: 'Resend' | 'Log'
  isConfigured(): boolean
  send(email: OutboundEmail, idempotencyKey: string): Promise<ProviderResult>
}

export type SendOutcome =
  | { state: 'sent'; messageId: string; providerId: string }
  | {
      state: 'queued'
      messageId: string
      reason: 'unknown_outcome' | 'retry_scheduled' | 'daily_cap' | 'mail_paused'
      nextAttemptAt: number
      detail: string
    }
  | { state: 'failed'; messageId: string; failureClass: FailureClass; detail: string }
  | { state: 'cap_reached'; messageId: string; resetsAt: number }

export type NewOutreachMessage = {
  messageId: string
  kind: 'outreach' | 'hunt'
  ycSlug: string
  companyName: string
  website: string | null
  fromAddress: string
  fromName: string | null
  to: string
  replyTo: string | null
  subject: string
  body: string
  resumeAttachmentId: string
  huntRunId: string | null
  createdBy: string | null
}

export type CreateOutreachResult =
  | { ok: true; messageId: string; leaseToken: string }
  | { ok: false; reason: 'cap_reached' | 'outreach_limit_reached' | 'in_progress' }

export type MessageState = {
  status: MessageStatus
  failureClass: FailureClass | null
  lastError: string | null
  providerId: string | null
}

export type DispatchOptions = { revertOnCap?: 'draft' | 'scheduled' }

export type SendPipeline = {
  createClaimedOutreach(input: NewOutreachMessage, now: number): Promise<CreateOutreachResult>
  dispatchClaimed(
    messageId: string,
    leaseToken: string,
    budget: Budget,
    options?: DispatchOptions,
  ): Promise<SendOutcome>
  messageState(messageId: string): Promise<MessageState | null>
  suppressedAmong(addresses: string[]): Promise<string[]>
}

export type QuotaUsage = {
  day: string
  sentToday: number
  dailyCap: number
  remaining: number
  byKind: Record<MessageKind, number>
  outreachSentToday: number
  resetsAt: number
  pausedUntil: number | null
  pauseReason: 'config_error' | 'quota_exhausted' | null
  providerDetail: string | null
}

export type IdentityOption = {
  id: string
  address: string
  display_name: string | null
  is_default: boolean
}

export type MailInfo = {
  quota(now: number): Promise<QuotaUsage>
  identities(): Promise<IdentityOption[]>
}

export type SendHookContext = {
  messageId: string
  kind: MessageKind
  finalStatus: 'sent' | 'failed' | 'canceled'
  // Equals messages.updated_at as written by the finalize statement, so hook guards can match it.
  now: number
  to: string[]
  fromAddress: string
  subject: string
  ycSlug: string | null
  context: { company_name: string; website: string | null } | null
  campaignId: string | null
  campaignRecipientId: string | null
  replyToInboundId: string | null
  providerId: string | null
  failureClass: FailureClass | null
  lastError: string | null
  // The audit actor: the message's creator, or the user who canceled it. `name` lets hook summaries
  // read "Riandra sent ..." (5.10); null or blank falls back to the email.
  createdBy: { id: string; email: string; name: string | null } | null
}

export type KindHooks = {
  onSent(ctx: SendHookContext, db: D1Database): D1PreparedStatement[]
  onFailed(ctx: SendHookContext, db: D1Database): D1PreparedStatement[]
  onCanceled(ctx: SendHookContext, db: D1Database): D1PreparedStatement[]
}

export type SendHooks = Record<MessageKind, KindHooks>
