import type { TCampaignRecipient, TCampaignStatus, TRecipientStatus } from '@/apis/campaigns'
import { DELIVERY_STYLES } from '@/components/features/mail/messages/message-status-badge'
import { TONE_CLASSES, type TTone } from '@/components/features/shared/tone'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

type TBadgeStyle = { label: string; tone: TTone; spinner?: boolean }

export const CAMPAIGN_STATUS_STYLES: Record<TCampaignStatus, TBadgeStyle> = {
  draft: { label: 'Draft', tone: 'muted' },
  scheduled: { label: 'Scheduled', tone: 'primary' },
  running: { label: 'Sending', tone: 'primary', spinner: true },
  paused: { label: 'Paused', tone: 'warning' },
  completed: { label: 'Completed', tone: 'success' },
  canceled: { label: 'Canceled', tone: 'muted' },
}

export const RECIPIENT_STATUS_LABELS: Record<TRecipientStatus, string> = {
  pending: 'Pending',
  queued: 'Queued',
  sent: 'Sent',
  failed: 'Failed',
  skipped: 'Skipped',
  canceled: 'Canceled',
}

const RECIPIENT_TONES: Record<TRecipientStatus, TTone> = {
  pending: 'muted',
  queued: 'primary',
  sent: 'success',
  failed: 'destructive',
  skipped: 'warning',
  canceled: 'muted',
}

const SKIP_REASONS: Record<NonNullable<TCampaignRecipient['skip_reason']>, string> = {
  suppressed: 'On the suppression list',
  missing_variables: 'Missing a value the message needs',
}

type TCampaignStatusBadgeProps = {
  status: TCampaignStatus
  className?: string
}

export function CampaignStatusBadge({ status, className }: TCampaignStatusBadgeProps) {
  const style = CAMPAIGN_STATUS_STYLES[status]
  return (
    <Badge variant="outline" className={cn(TONE_CLASSES[style.tone], className)}>
      {style.spinner && <Spinner />}
      {style.label}
    </Badge>
  )
}

function recipientStyle(recipient: TCampaignRecipient): TBadgeStyle & { hint: string | null } {
  if (recipient.status === 'sent' && recipient.delivery_status) {
    const delivery = DELIVERY_STYLES[recipient.delivery_status]
    return { ...delivery, hint: recipient.last_error }
  }
  const hint =
    recipient.status === 'skipped' && recipient.skip_reason
      ? SKIP_REASONS[recipient.skip_reason]
      : recipient.last_error
  return {
    label: RECIPIENT_STATUS_LABELS[recipient.status],
    tone: RECIPIENT_TONES[recipient.status],
    hint,
  }
}

export function RecipientStatusBadge({ recipient }: { recipient: TCampaignRecipient }) {
  const style = recipientStyle(recipient)
  const badge = (
    <Badge variant="outline" className={TONE_CLASSES[style.tone]}>
      {style.label}
    </Badge>
  )
  if (!style.hint) {
    return badge
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-xs">{style.hint}</TooltipContent>
    </Tooltip>
  )
}
