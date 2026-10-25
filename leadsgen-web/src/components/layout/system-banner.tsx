import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react'
import { useSettings, type TSettings } from '@/apis/settings'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { cn } from '@/lib/utils'
import { formatDateTime, formatRelative, formatTime } from '@/libs/datetime'
import { PAGE_GUTTER } from './page-gutter'

type TSystemNotice = {
  title: string
  description: string
  destructive: boolean
}

export function systemNotice(
  settings: TSettings | undefined,
  now: number = Date.now(),
): TSystemNotice | null {
  const system = settings?.system
  const quota = settings?.quota
  if (system?.provider_health === 'config_error') {
    return {
      title: 'Sending is paused',
      description:
        system.provider_detail ??
        'Resend rejected the configuration. Check RESEND_API_KEY and the sender domain.',
      destructive: true,
    }
  }
  const pausedUntil = quota?.paused_until ?? null
  if (
    system?.provider_health === 'quota_exhausted' ||
    (pausedUntil && Date.parse(pausedUntil) > now)
  ) {
    return {
      title: 'Resend quota exhausted',
      description: pausedUntil
        ? `Sending resumes at ${formatDateTime(pausedUntil)}.`
        : 'Sending resumes when the Resend quota resets.',
      destructive: false,
    }
  }
  if (system && !system.scheduler_healthy) {
    return {
      title: 'Scheduled sends are delayed',
      description: system.last_tick_at
        ? `The scheduler last ran ${formatRelative(system.last_tick_at, now)}. Queued and scheduled messages wait until it runs again.`
        : 'The scheduler has not run yet. Queued and scheduled messages wait until it runs.',
      destructive: false,
    }
  }
  if (quota && quota.daily_cap <= 0) {
    return {
      title: 'Sending is turned off',
      description: 'The daily cap is 0. Change it in Settings > Sending.',
      destructive: false,
    }
  }
  if (quota && quota.remaining <= 0) {
    return {
      title: 'Daily cap reached',
      description: `New messages wait until ${formatTime(quota.resets_at)} your time.`,
      destructive: false,
    }
  }
  return null
}

export function SystemBanner() {
  const { data: settings } = useSettings()
  const notice = systemNotice(settings)

  if (!notice) {
    return null
  }

  return (
    <Alert
      variant={notice.destructive ? 'destructive' : 'default'}
      className={cn(PAGE_GUTTER, 'mt-2 w-auto')}
    >
      {notice.destructive ? <CircleAlertIcon /> : <TriangleAlertIcon />}
      <AlertTitle>{notice.title}</AlertTitle>
      <AlertDescription>{notice.description}</AlertDescription>
    </Alert>
  )
}
