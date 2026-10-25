import { SendIcon } from 'lucide-react'
import type { TQuotaSummary } from '@/apis/settings'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { formatTime } from '@/libs/datetime'

const WARNING_RATIO = 0.7

const TONES = {
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-warning/30 bg-warning/10 text-warning',
  destructive: 'border-destructive/30 bg-destructive/10 text-destructive',
} as const

export function quotaTone(quota: TQuotaSummary): keyof typeof TONES {
  if (quota.daily_cap <= 0 || quota.remaining <= 0) {
    return 'destructive'
  }
  return quota.sent_today / quota.daily_cap >= WARNING_RATIO ? 'warning' : 'success'
}

type TQuotaBadgeProps = {
  quota: TQuotaSummary
  className?: string
}

export function QuotaBadge({ quota, className }: TQuotaBadgeProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Badge variant="outline" className={cn(TONES[quotaTone(quota)], 'tabular-nums', className)}>
          <SendIcon />
          {quota.sent_today}/{quota.daily_cap} today
        </Badge>
      </TooltipTrigger>
      <TooltipContent>
        {quota.daily_cap <= 0
          ? 'Sending is turned off because the daily cap is 0'
          : `Resets at ${formatTime(quota.resets_at)} your time`}
      </TooltipContent>
    </Tooltip>
  )
}
