import { z } from 'zod'
import type { TAttachmentMeta } from '@/apis/attachments/types'
import type {
  TCampaign,
  TCampaignCounts,
  TCampaignEstimate,
  TCampaignStatus,
  TCampaignSummary,
  TCampaignUpdate,
  TPausedReason,
} from '@/apis/campaigns/types'
import type { TQuotaSummary } from '@/apis/settings/types'
import {
  formatBytes,
  formatDateTime,
  formatShortDate,
  formatTime,
  isDateTimeLocalValue,
  localTimeZone,
  toUtcIso,
} from '@/libs/datetime'
import { isAllowedSender, parseAddress } from '@/libs/email-address'
import type { TAttachmentLimits } from '@/libs/files'

export const THROTTLE_OPTIONS = [1, 2, 3, 4, 5] as const
export const MAX_CAMPAIGN_NAME = 120
export const MAX_FROM_NAME = 100
export const MAX_SUBJECT_TEMPLATE = 998
export const MAX_BODY_TEMPLATE = 100_000
export const MAX_OPT_OUT_TEXT = 500

export const CAMPAIGN_ATTACHMENT_LIMITS: TAttachmentLimits = {
  maxFiles: 3,
  maxFileBytes: 5 * 1024 * 1024,
  maxTotalBytes: 10 * 1024 * 1024,
}

export type TCampaignContent = {
  name: string
  from_address: string
  from_name: string
  reply_to: string
  subject_template: string
  body_template: string
  include_opt_out: boolean
  opt_out_text: string
  throttle_per_minute: number
  attachments: TAttachmentMeta[]
}

export type TCampaignAction = 'pause' | 'resume' | 'cancel' | 'delete'

export type TLaunchCheckKey = 'sender' | 'subject' | 'body' | 'recipients' | 'attachments'

export type TLaunchCheck = { key: TLaunchCheckKey; label: string; ok: boolean; detail: string }

export type TAutoPauseReason = Exclude<TPausedReason, 'user'>

export const AUTO_PAUSE_COPY: Record<TAutoPauseReason, { title: string; description: string }> = {
  complaint: {
    title: 'Paused after a spam complaint',
    description:
      'A recipient marked one of these messages as spam. Check the list and the message before you resume.',
  },
  bounce_rate: {
    title: 'Paused because too many messages bounced',
    description:
      'At least 5% of the messages sent so far bounced. Clean up the recipient list before you resume.',
  },
}

const CAMPAIGN_ACTIONS: Record<TCampaignStatus, TCampaignAction[]> = {
  draft: ['delete'],
  scheduled: ['pause', 'cancel'],
  running: ['pause', 'cancel'],
  paused: ['resume', 'cancel'],
  completed: [],
  canceled: [],
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function senderMessage(domains: readonly string[]): string {
  if (domains.length === 0) {
    return 'No sender domain is configured, so sending is disabled'
  }
  return `Send from a lowercase address on ${domains.join(', ')}`
}

export function campaignContentFields(domains: readonly string[]) {
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, 'Name the campaign')
      .max(MAX_CAMPAIGN_NAME, `Use at most ${MAX_CAMPAIGN_NAME} characters`),
    from_address: z
      .string()
      .refine(
        (address) => address === '' || isAllowedSender(address, domains),
        senderMessage(domains),
      ),
    from_name: z.string().max(MAX_FROM_NAME, `Use at most ${MAX_FROM_NAME} characters`),
    reply_to: z
      .string()
      .refine(
        (address) => address.trim() === '' || parseAddress(address) !== null,
        'Enter a valid address',
      ),
    subject_template: z
      .string()
      .max(MAX_SUBJECT_TEMPLATE, `Use at most ${MAX_SUBJECT_TEMPLATE} characters`),
    body_template: z.string().max(MAX_BODY_TEMPLATE, 'The message is too long'),
    include_opt_out: z.boolean(),
    opt_out_text: z.string().max(MAX_OPT_OUT_TEXT, `Use at most ${MAX_OPT_OUT_TEXT} characters`),
    throttle_per_minute: z.number().int().min(1).max(5),
    attachments: z
      .array(
        z.object({
          id: z.string(),
          filename: z.string(),
          content_type: z.string(),
          size_bytes: z.number(),
        }),
      )
      .max(
        CAMPAIGN_ATTACHMENT_LIMITS.maxFiles,
        `Attach at most ${CAMPAIGN_ATTACHMENT_LIMITS.maxFiles} files`,
      )
      .refine(
        (files) =>
          files.reduce((total, file) => total + file.size_bytes, 0) <=
          CAMPAIGN_ATTACHMENT_LIMITS.maxTotalBytes,
        'Attachments must total 10 MB or less',
      ),
  })
}

export function campaignContentSchema(domains: readonly string[]) {
  return campaignContentFields(domains).refine(
    (value) => !value.include_opt_out || value.opt_out_text.trim() !== '',
    { message: 'Write the opt-out line or turn it off', path: ['opt_out_text'] },
  )
}

export function contentDefaults(campaign: TCampaign): TCampaignContent {
  return {
    name: campaign.name,
    from_address: campaign.from_address,
    from_name: campaign.from_name ?? '',
    reply_to: campaign.reply_to ?? '',
    subject_template: campaign.subject_template,
    body_template: campaign.body_template,
    include_opt_out: campaign.include_opt_out,
    opt_out_text: campaign.opt_out_text,
    throttle_per_minute: campaign.throttle_per_minute,
    attachments: campaign.attachments,
  }
}

export function toCampaignUpdate(values: TCampaignContent, version: number): TCampaignUpdate {
  return {
    name: values.name.trim(),
    from_address: values.from_address.trim().toLowerCase(),
    from_name: values.from_name.trim() || null,
    reply_to: values.reply_to.trim() || null,
    subject_template: values.subject_template,
    body_template: values.body_template,
    include_opt_out: values.include_opt_out,
    opt_out_text: values.opt_out_text,
    throttle_per_minute: values.throttle_per_minute,
    attachment_ids: values.attachments.map((attachment) => attachment.id),
    version,
  }
}

export function sameContentValues(a: TCampaignContent, b: TCampaignContent): boolean {
  return JSON.stringify(toCampaignUpdate(a, 0)) === JSON.stringify(toCampaignUpdate(b, 0))
}

export function sameContent(a: TCampaign, b: TCampaign): boolean {
  return sameContentValues(contentDefaults(a), contentDefaults(b))
}

export function launchChecks(campaign: TCampaign, domains: readonly string[]): TLaunchCheck[] {
  const sender = isAllowedSender(campaign.from_address, domains)
  const subject = campaign.subject_template.replace(/[\r\n]+/g, ' ').trim()
  const body = campaign.body_template.trim()
  const { pending, skipped } = campaign.counts
  const files = campaign.attachments.length
  const bytes = campaign.attachments.reduce((total, file) => total + file.size_bytes, 0)
  const attachmentsOk =
    files <= CAMPAIGN_ATTACHMENT_LIMITS.maxFiles &&
    bytes <= CAMPAIGN_ATTACHMENT_LIMITS.maxTotalBytes
  return [
    {
      key: 'sender',
      label: 'Sender',
      ok: sender,
      detail: sender
        ? campaign.from_address
        : campaign.from_address
          ? `${campaign.from_address} cannot send. ${senderMessage(domains)}.`
          : 'Choose who the campaign comes from',
    },
    {
      key: 'subject',
      label: 'Subject',
      ok: subject !== '',
      detail: subject || 'Write a subject',
    },
    {
      key: 'body',
      label: 'Message',
      ok: body !== '',
      detail: body ? plural(campaign.body_template.length, 'character') : 'Write the message',
    },
    {
      key: 'recipients',
      label: 'Recipients',
      ok: pending > 0,
      detail:
        pending > 0
          ? `${pending} ready to send${skipped > 0 ? `, ${skipped} skipped` : ''}`
          : 'Add at least one recipient who is not suppressed',
    },
    {
      key: 'attachments',
      label: 'Attachments',
      ok: attachmentsOk,
      detail:
        files === 0
          ? 'None'
          : `${plural(files, 'file')}, ${formatBytes(bytes)}${attachmentsOk ? '' : '. Keep it to 3 files and 10 MB.'}`,
    },
  ]
}

export function throttleLabel(perMinute: number): string {
  return `${perMinute} per minute`
}

export function hourlyLabel(perMinute: number): string {
  return `about ${perMinute * 60} per hour`
}

export function sendingTime(recipients: number, perMinute: number): string {
  const minutes = Math.ceil(recipients / Math.max(1, perMinute))
  if (minutes < 60) {
    return `about ${plural(Math.max(1, minutes), 'minute')}`
  }
  const hours = Math.round(minutes / 30) / 2
  return `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`
}

export function estimateText(estimate: TCampaignEstimate): string {
  const { remaining, remaining_cap_today: capLeft, days_needed: days } = estimate
  if (remaining === 0) {
    return 'Nothing left to send'
  }
  const head = `${plural(remaining, 'recipient')}, ${plural(capLeft, 'send')} left today`
  if (days === null) {
    return `${head}, but sending is off because the daily cap is 0`
  }
  return days <= 1 ? `${head}, can finish today` : `${head}, about ${days} days`
}

export function startSummary(localValue: string): string | null {
  if (!isDateTimeLocalValue(localValue)) {
    return null
  }
  const iso = toUtcIso(localValue)
  return `Starts ${formatShortDate(iso)} at ${formatTime(iso)} ${localTimeZone()} (${formatTime(iso, 'UTC')} UTC)`
}

export function isAutoPaused(
  campaign: Pick<TCampaignSummary, 'status' | 'paused_reason'>,
): boolean {
  return (
    campaign.status === 'paused' &&
    (campaign.paused_reason === 'complaint' || campaign.paused_reason === 'bounce_rate')
  )
}

export function campaignStatusLine(
  campaign: Pick<
    TCampaign,
    'status' | 'paused_reason' | 'start_at' | 'completed_at' | 'canceled_at' | 'throttle_per_minute'
  >,
  quota: TQuotaSummary | undefined,
  now: number = Date.now(),
): string {
  switch (campaign.status) {
    case 'draft':
      return 'Draft. Write the message, add recipients, then review and launch.'
    case 'scheduled':
      return campaign.start_at ? `Starts ${formatDateTime(campaign.start_at)}` : 'Scheduled'
    case 'running':
      if (quota?.paused_until && Date.parse(quota.paused_until) > now) {
        return `Sending is paused until ${formatTime(quota.paused_until)}`
      }
      if (quota && (quota.daily_cap <= 0 || quota.remaining <= 0)) {
        return `Waiting for the daily cap; resumes at ${formatTime(quota.resets_at)}`
      }
      return `Sending ${throttleLabel(campaign.throttle_per_minute)}`
    case 'paused':
      if (campaign.paused_reason === 'complaint' || campaign.paused_reason === 'bounce_rate') {
        return AUTO_PAUSE_COPY[campaign.paused_reason].title
      }
      return 'Paused. Resume to continue sending.'
    case 'completed':
      return campaign.completed_at
        ? `Completed ${formatDateTime(campaign.completed_at)}`
        : 'Completed'
    case 'canceled':
      return campaign.canceled_at ? `Canceled ${formatDateTime(campaign.canceled_at)}` : 'Canceled'
  }
}

export function campaignActions(status: TCampaignStatus): TCampaignAction[] {
  return CAMPAIGN_ACTIONS[status]
}

export function campaignProgress(counts: TCampaignCounts): {
  processed: number
  total: number
  percent: number
} {
  const processed = counts.sent + counts.failed + counts.skipped + counts.canceled
  const percent = counts.total > 0 ? Math.min(100, Math.round((processed / counts.total) * 100)) : 0
  return { processed, total: counts.total, percent }
}

export function missingLines(missing: Record<string, number>): string[] {
  return Object.entries(missing)
    .filter(([, count]) => count > 0)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, count]) => `{{${name}}}: ${plural(count, 'recipient')} without a value`)
}
