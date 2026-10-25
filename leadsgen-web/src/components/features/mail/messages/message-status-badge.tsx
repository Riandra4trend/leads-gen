import type {
  TDeliveryStatus,
  TMessageKind,
  TMessageStatus,
  TMessageSummary,
} from '@/apis/messages'
import { TONE_CLASSES, type TTone } from '@/components/features/shared/tone'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { formatTime } from '@/libs/datetime'

type TStatusStyle = { label: string; tone: TTone; spinner?: boolean; hint?: string }

const STATUS_STYLES: Record<TMessageStatus, TStatusStyle> = {
  draft: { label: 'Draft', tone: 'muted' },
  scheduled: { label: 'Scheduled', tone: 'primary' },
  queued: { label: 'Queued', tone: 'primary' },
  sending: { label: 'Sending', tone: 'primary', spinner: true },
  sent: { label: 'Sent', tone: 'success' },
  failed: { label: 'Failed', tone: 'destructive' },
  canceled: { label: 'Canceled', tone: 'muted' },
}

export const DELIVERY_STYLES: Record<TDeliveryStatus, TStatusStyle> = {
  delivered: { label: 'Delivered', tone: 'success' },
  delayed: { label: 'Delayed', tone: 'warning' },
  bounced: { label: 'Bounced', tone: 'destructive' },
  complained: { label: 'Complained', tone: 'destructive' },
  failed: { label: 'Failed', tone: 'destructive' },
  suppressed: { label: 'Suppressed', tone: 'destructive' },
}

export const KIND_LABELS: Record<TMessageKind, string> = {
  compose: 'Compose',
  reply: 'Reply',
  campaign: 'Campaign',
  test: 'Test',
  outreach: 'Outreach',
  hunt: 'Hunt',
}

export function messageStatusStyle(
  message: TMessageSummary,
  now: number = Date.now(),
): TStatusStyle {
  if (message.status === 'sent' && message.delivery_status) {
    return DELIVERY_STYLES[message.delivery_status]
  }
  if (message.status === 'queued' && message.error_code === 'daily_cap') {
    return {
      label: 'Waiting for quota',
      tone: 'warning',
      hint: 'Waiting for the daily cap to reset',
    }
  }
  if (message.status === 'queued' && message.attempts > 0 && message.next_attempt_at) {
    return {
      label: `Retrying at ${formatTime(message.next_attempt_at)}`,
      tone: 'warning',
      hint: message.last_error ?? undefined,
    }
  }
  if (
    message.status === 'scheduled' &&
    message.scheduled_at &&
    Date.parse(message.scheduled_at) < now
  ) {
    return { label: 'Waiting for the daily cap', tone: 'warning' }
  }
  if (message.status === 'failed') {
    return {
      label: message.failure_class === 'suppressed' ? 'Suppressed' : 'Failed',
      tone: 'destructive',
      hint: message.last_error ?? undefined,
    }
  }
  return STATUS_STYLES[message.status]
}

type TMessageStatusBadgeProps = {
  message: TMessageSummary
  className?: string
}

export function MessageStatusBadge({ message, className }: TMessageStatusBadgeProps) {
  const style = messageStatusStyle(message)
  const badge = (
    <Badge variant="outline" className={cn(TONE_CLASSES[style.tone], className)}>
      {style.spinner && <Spinner />}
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
