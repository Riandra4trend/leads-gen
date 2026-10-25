import { useForm } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import {
  ActivityIcon,
  CircleAlertIcon,
  CirclePauseIcon,
  GlobeIcon,
  MailIcon,
  PlayIcon,
  SaveIcon,
  ServerIcon,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import {
  mailSettingsKeys,
  useMailConfig,
  useQuota,
  useUpdateMailConfig,
  type TMailConfig,
  type TQuota,
} from '@/apis/mail-settings'
import type { TMessageKind } from '@/apis/messages'
import { useSettings, type TSettings } from '@/apis/settings'
import { KIND_LABELS } from '@/components/features/mail/messages/message-status-badge'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { TONE_CLASSES, type TTone } from '@/components/features/shared/tone'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { QuotaBadge } from '@/components/layout/quota-badge'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { errorCode, errorMessage } from '@/libs/axios'
import { formatDateTime, formatRelative, formatTime } from '@/libs/datetime'
import { toFieldErrors } from '@/libs/form'

const KINDS: TMessageKind[] = ['compose', 'reply', 'campaign', 'test', 'outreach', 'hunt']

const PROVIDER_HEALTH: Record<
  NonNullable<TSettings['system']>['provider_health'],
  { label: string; tone: TTone }
> = {
  ok: { label: 'Working', tone: 'success' },
  config_error: { label: 'Configuration error', tone: 'destructive' },
  quota_exhausted: { label: 'Quota exhausted', tone: 'warning' },
}

function capSchema(max: number) {
  return z.object({
    use_default: z.boolean(),
    cap: z
      .number({ error: `Enter a number from 0 to ${max}` })
      .int('Use a whole number')
      .min(0, 'Use 0 or more')
      .max(max, `Use at most ${max}`),
  })
}

function StatusBadge({ label, tone }: { label: string; tone: TTone }) {
  return (
    <Badge variant="outline" className={TONE_CLASSES[tone]}>
      {label}
    </Badge>
  )
}

function CardSkeleton({ className }: { className?: string }) {
  return <Skeleton className={cn(PAGE_GUTTER, 'h-48', className)} />
}

function DailyCapForm({ config }: { config: TMailConfig }) {
  const queryClient = useQueryClient()
  const update = useUpdateMailConfig()
  const [confirmStop, setConfirmStop] = useState(false)
  const stopped = config.effective_daily_send_cap === 0

  const save = (dailySendCap: number | null, message: string) =>
    update.mutateAsync({ daily_send_cap: dailySendCap, version: config.version }).then(
      () => toast(message),
      (error: unknown) => {
        if (errorCode(error) === 'version_conflict') {
          void queryClient.invalidateQueries({ queryKey: mailSettingsKeys.all })
          toast.error('Someone else changed the daily cap', {
            description:
              'The current value is shown now. Try again if you still want to change it.',
          })
          return
        }
        toast.error('Could not change the daily cap', { description: errorMessage(error) })
      },
    )

  const form = useForm({
    defaultValues: {
      use_default: config.daily_send_cap === null,
      cap: config.daily_send_cap ?? config.default_daily_send_cap,
    },
    validators: { onSubmit: capSchema(config.max) },
    onSubmit: ({ value }) => {
      const next = value.use_default ? null : value.cap
      void save(next, next === null ? 'Daily cap set to the default' : `Daily cap set to ${next}`)
    },
  })

  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Daily cap</CardTitle>
        <CardDescription>
          The most emails Leads Gen sends per UTC day, across compose, campaigns and outreach.
          Messages over the cap wait for the next day.
        </CardDescription>
        <CardAction>
          <StatusBadge
            label={stopped ? 'Sending stopped' : `${config.effective_daily_send_cap} per day`}
            tone={stopped ? 'destructive' : 'success'}
          />
        </CardAction>
      </CardHeader>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void form.handleSubmit()
        }}
      >
        <CardContent>
          <FieldGroup className="gap-4">
            {stopped && (
              <Alert variant="destructive">
                <CirclePauseIcon />
                <AlertTitle>All sending is stopped</AlertTitle>
                <AlertDescription>
                  The daily cap is 0, so nothing is sent: not compose, campaigns, scheduled mail or
                  outreach.
                </AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={update.isPending}
                    onClick={() =>
                      void save(
                        null,
                        `Sending resumed with the default cap of ${config.default_daily_send_cap}`,
                      )
                    }
                  >
                    <PlayIcon />
                    Resume sending
                  </Button>
                </AlertAction>
              </Alert>
            )}
            <form.Field name="use_default">
              {(field) => (
                <Field orientation="horizontal" className="items-start">
                  <Switch
                    id="sending-use-default"
                    checked={field.state.value}
                    onCheckedChange={field.handleChange}
                  />
                  <FieldContent>
                    <FieldLabel htmlFor="sending-use-default">Use the default</FieldLabel>
                    <FieldDescription>
                      {config.default_daily_send_cap} per day, from the DAILY_SEND_CAP setting.
                    </FieldDescription>
                  </FieldContent>
                </Field>
              )}
            </form.Field>
            <form.Subscribe selector={(state) => state.values.use_default}>
              {(useDefault) =>
                !useDefault && (
                  <form.Field name="cap">
                    {(field) => (
                      <Field data-invalid={field.state.meta.errors.length > 0}>
                        <FieldLabel htmlFor="sending-cap">Emails per day</FieldLabel>
                        <Input
                          id="sending-cap"
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={config.max}
                          className="w-full sm:w-40"
                          value={Number.isNaN(field.state.value) ? '' : field.state.value}
                          onChange={(event) =>
                            field.handleChange(
                              event.target.value === '' ? Number.NaN : Number(event.target.value),
                            )
                          }
                          aria-invalid={field.state.meta.errors.length > 0}
                        />
                        <FieldDescription>
                          From 0 to {config.max}. 0 stops all sending.
                        </FieldDescription>
                        <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                      </Field>
                    )}
                  </form.Field>
                )
              }
            </form.Subscribe>
          </FieldGroup>
        </CardContent>
        <CardFooter className="mt-4 flex-wrap justify-end gap-2 border-t">
          {!stopped && (
            <Button
              type="button"
              variant="outline"
              className="text-destructive hover:text-destructive sm:mr-auto"
              disabled={update.isPending}
              onClick={() => setConfirmStop(true)}
            >
              <CirclePauseIcon />
              Stop all sending
            </Button>
          )}
          <Button type="submit" disabled={update.isPending}>
            {update.isPending ? <Spinner /> : <SaveIcon />}
            Save cap
          </Button>
        </CardFooter>
      </form>
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="Stop all sending?"
        description="The daily cap becomes 0. Nothing is sent, including scheduled messages, campaigns and outreach, until you raise it again."
        confirmLabel="Stop sending"
        destructive
        onConfirm={() => {
          setConfirmStop(false)
          void save(0, 'All sending stopped')
        }}
      />
    </Card>
  )
}

function DailyCapCard() {
  const config = useMailConfig()
  if (config.isPending) {
    return <CardSkeleton />
  }
  if (config.isError) {
    return (
      <Alert variant="destructive" className={cn(PAGE_GUTTER, 'w-auto')}>
        <CircleAlertIcon />
        <AlertTitle>Could not load the daily cap</AlertTitle>
        <AlertDescription>{errorMessage(config.error)}</AlertDescription>
      </Alert>
    )
  }
  return <DailyCapForm key={config.data.version} config={config.data} />
}

function activePause(quota: TQuota, now: number = Date.now()): string | null {
  return quota.paused_until && Date.parse(quota.paused_until) > now ? quota.paused_until : null
}

function QuotaDetails({ quota }: { quota: TQuota }) {
  const percent =
    quota.daily_cap > 0
      ? Math.min(100, Math.round((quota.sent_today / quota.daily_cap) * 100))
      : 100
  const pausedUntil = activePause(quota)
  return (
    <CardContent className="flex flex-col gap-4">
      <Field>
        <FieldLabel htmlFor="sending-usage" className="tabular-nums">
          {quota.sent_today} of {quota.daily_cap} sent
        </FieldLabel>
        <Progress id="sending-usage" value={percent} />
        <FieldDescription className="tabular-nums">
          {quota.remaining} left. Resets at {formatTime(quota.resets_at)} your time (
          {formatTime(quota.resets_at, 'UTC')} UTC).
        </FieldDescription>
      </Field>
      {pausedUntil && (
        <Alert>
          <CirclePauseIcon />
          <AlertTitle>Sending is paused</AlertTitle>
          <AlertDescription>
            {quota.pause_reason === 'config_error'
              ? 'Resend rejected the configuration.'
              : 'The Resend quota is used up.'}{' '}
            Sending resumes at {formatDateTime(pausedUntil)}.
            {quota.provider_detail ? ` ${quota.provider_detail}` : ''}
          </AlertDescription>
        </Alert>
      )}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {KINDS.map((kind) => (
          <Item key={kind} variant="muted" size="xs">
            <ItemContent>
              <ItemDescription>{KIND_LABELS[kind]}</ItemDescription>
              <ItemTitle className="font-mono tabular-nums">{quota.by_kind[kind] ?? 0}</ItemTitle>
            </ItemContent>
          </Item>
        ))}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Outreach</dt>
        <dd className="tabular-nums">
          {quota.outreach_sent_today} of {quota.outreach_daily_limit}, the limit set in Profile. It
          also counts toward the daily cap.
        </dd>
        <dt className="text-muted-foreground">File storage</dt>
        <dd className="tabular-nums">
          {quota.kv.writes_today} writes today. Uploads stop at {quota.kv.upload_ceiling} and
          inbound attachments at {quota.kv.inbound_ceiling}.
        </dd>
      </dl>
    </CardContent>
  )
}

function QuotaCard() {
  const quota = useQuota()
  if (quota.isPending) {
    return <CardSkeleton />
  }
  if (quota.isError) {
    return (
      <Alert variant="destructive" className={cn(PAGE_GUTTER, 'w-auto')}>
        <CircleAlertIcon />
        <AlertTitle>Could not load today's usage</AlertTitle>
        <AlertDescription>{errorMessage(quota.error)}</AlertDescription>
      </Alert>
    )
  }
  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Today</CardTitle>
        <CardDescription>
          Usage for {quota.data.day} (UTC), by where the mail came from.
        </CardDescription>
        <CardAction>
          <QuotaBadge quota={quota.data} />
        </CardAction>
      </CardHeader>
      <QuotaDetails quota={quota.data} />
    </Card>
  )
}

function SystemCard({ settings }: { settings: TSettings | undefined }) {
  const system = settings?.system
  const domains = settings?.sender_domains ?? []
  const health = system ? PROVIDER_HEALTH[system.provider_health] : null
  return (
    <Card className={cn(PAGE_GUTTER, 'mb-6')}>
      <CardHeader>
        <CardTitle>System</CardTitle>
        <CardDescription>
          The scheduler, the mail provider and where mail may come from.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ItemGroup className="gap-2">
          <Item variant="outline" size="sm">
            <ItemMedia variant="icon">
              <ActivityIcon />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Scheduler</ItemTitle>
              <ItemDescription>
                {system?.last_tick_at
                  ? `Last ran ${formatRelative(system.last_tick_at)} (${formatDateTime(system.last_tick_at)}). It sends queued mail, campaigns and hunts every minute.`
                  : 'Has not run yet. Queued and scheduled mail waits until it does.'}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <StatusBadge
                label={system?.scheduler_healthy ? 'Healthy' : 'Delayed'}
                tone={system?.scheduler_healthy ? 'success' : 'warning'}
              />
            </ItemActions>
          </Item>
          <Item variant="outline" size="sm">
            <ItemMedia variant="icon">
              <MailIcon />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Mail provider: {settings?.mailer_provider ?? 'Unknown'}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {system?.provider_detail ??
                  (settings?.mailer_configured
                    ? `Sending as ${settings.sender || 'the outreach sender'}.`
                    : 'Set RESEND_API_KEY and an outreach sender in Settings > Profile.')}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {health && <StatusBadge label={health.label} tone={health.tone} />}
            </ItemActions>
          </Item>
          <Item variant="outline" size="sm">
            <ItemMedia variant="icon">
              <GlobeIcon />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>Sender domains</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {domains.length > 0
                  ? 'Mail can only come from addresses on these domains. Change SENDER_DOMAINS to add one.'
                  : 'No sender domain is configured, so sending is disabled. Set SENDER_DOMAINS.'}
              </ItemDescription>
              {domains.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {domains.map((domain) => (
                    <Badge key={domain} variant="secondary" className="font-mono">
                      {domain}
                    </Badge>
                  ))}
                </div>
              )}
            </ItemContent>
            <ItemActions>
              <StatusBadge
                label={domains.length > 0 ? `${domains.length} allowed` : 'None'}
                tone={domains.length > 0 ? 'success' : 'destructive'}
              />
            </ItemActions>
          </Item>
          <Item variant="outline" size="sm">
            <ItemMedia variant="icon">
              <ServerIcon />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>Sending configured</ItemTitle>
              <ItemDescription>
                {settings?.mailer_configured
                  ? 'The API key and the outreach sender are set.'
                  : 'Outreach sends are blocked until the API key and the outreach sender are set.'}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <StatusBadge
                label={settings?.mailer_configured ? 'Ready' : 'Not ready'}
                tone={settings?.mailer_configured ? 'success' : 'destructive'}
              />
            </ItemActions>
          </Item>
        </ItemGroup>
      </CardContent>
    </Card>
  )
}

export function SendingPage() {
  const { data: settings } = useSettings()
  return (
    <>
      <DailyCapCard />
      <QuotaCard />
      <SystemCard settings={settings} />
    </>
  )
}
