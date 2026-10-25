import { useQueryClient } from '@tanstack/react-query'
import {
  CalendarClockIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  FlaskConicalIcon,
  RocketIcon,
  TriangleAlertIcon,
  UsersIcon,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  campaignKeys,
  useCampaignPreview,
  useLaunchCampaign,
  useSendCampaignTest,
  type TCampaign,
  type TMissingVariablesDetails,
  type TPreviewInput,
} from '@/apis/campaigns'
import type { TDailyCapDetails, TSendResult } from '@/apis/messages'
import { useSettings } from '@/apis/settings'
import { scheduleProblem } from '@/components/features/mail/compose/compose-schema'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup, ButtonGroupText } from '@/components/ui/button-group'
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
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { errorCode, errorDetails, errorFields, errorMessage } from '@/libs/axios'
import {
  formatDateTime,
  formatRelative,
  localTimeZone,
  localValueAtHour,
  minScheduleLocal,
  toUtcIso,
  utcOffsetLabel,
} from '@/libs/datetime'
import {
  estimateText,
  hourlyLabel,
  launchChecks,
  missingLines,
  sendingTime,
  startSummary,
  throttleLabel,
  type TLaunchCheck,
} from './campaign-builder'
import type { TCampaignStep } from './campaigns-search'

const PREVIEW_INPUT: TPreviewInput = { limit: 10 }
const MORNING_HOUR = 8
const NO_DOMAINS: string[] = []

const TEST_CHECKS: ReadonlySet<TLaunchCheck['key']> = new Set(['sender', 'subject', 'body'])

const CHECK_STEPS: Record<TLaunchCheck['key'], Exclude<TCampaignStep, 'review'>> = {
  sender: 'content',
  subject: 'content',
  body: 'content',
  attachments: 'content',
  recipients: 'recipients',
}

type TStart = 'now' | 'later'

function announceTest({ message, dispatch }: TSendResult) {
  const to = message.to[0] ?? 'you'
  if (dispatch.state === 'sent') {
    toast.success(`Test sent to ${to}`)
  } else if (dispatch.state === 'failed') {
    toast.error('The test could not be sent', { description: dispatch.detail ?? undefined })
  } else {
    toast('Test queued', { description: dispatch.detail ?? 'It goes out within a few minutes.' })
  }
}

function testError(error: unknown) {
  if (errorCode(error) === 'daily_cap_reached') {
    const resetsAt = errorDetails<TDailyCapDetails>(error).resets_at
    toast.error('Daily cap reached', {
      description: resetsAt
        ? `Tests count toward the cap. It resets ${formatDateTime(resetsAt)}.`
        : errorMessage(error),
    })
    return
  }
  const fields = Object.values(errorFields(error))
  toast.error('Could not send the test', {
    description: fields.length > 0 ? fields.join('. ') : errorMessage(error),
  })
}

function Checklist({
  checks,
  onEdit,
}: {
  checks: TLaunchCheck[]
  onEdit: (step: Exclude<TCampaignStep, 'review'>) => void
}) {
  return (
    <ItemGroup className="gap-1">
      {checks.map((check) => (
        <Item key={check.key} size="xs" className="px-0 py-1">
          <ItemMedia variant="icon">
            {check.ok ? (
              <CircleCheckIcon className="text-success" />
            ) : (
              <CircleAlertIcon className="text-destructive" />
            )}
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle>{check.label}</ItemTitle>
            <ItemDescription className={cn('truncate', !check.ok && 'text-destructive')}>
              {check.detail}
            </ItemDescription>
          </ItemContent>
          {!check.ok && (
            <ItemActions>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => onEdit(CHECK_STEPS[check.key])}
              >
                Fix
              </Button>
            </ItemActions>
          )}
        </Item>
      ))}
    </ItemGroup>
  )
}

type TCampaignReviewStepProps = {
  campaign: TCampaign
  onEdit: (step: Exclude<TCampaignStep, 'review'>) => void
  onLaunched: () => void
}

export function CampaignReviewStep({ campaign, onEdit, onLaunched }: TCampaignReviewStepProps) {
  const queryClient = useQueryClient()
  const { data: settings } = useSettings()
  const domains = settings?.sender_domains ?? NO_DOMAINS
  const pending = campaign.counts.pending
  const preview = useCampaignPreview(campaign.id, PREVIEW_INPUT, pending > 0)
  const launch = useLaunchCampaign()
  const test = useSendCampaignTest()
  const [index, setIndex] = useState(0)
  const [skipMissing, setSkipMissing] = useState(false)
  const [start, setStart] = useState<TStart>('now')
  const [startLocal, setStartLocal] = useState(() => localValueAtHour(1, MORNING_HOUR))
  const [startTouched, setStartTouched] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [launchProblem, setLaunchProblem] = useState<string | null>(null)
  const [serverMissing, setServerMissing] = useState<Record<string, number> | null>(null)

  const checks = launchChecks(campaign, domains)
  const ready = checks.every((check) => check.ok)
  const items = preview.data?.data ?? []
  const current = items[Math.min(index, Math.max(0, items.length - 1))]
  const missing = serverMissing ?? preview.data?.summary.missing ?? {}
  const missingText = missingLines(missing)
  const startError = start === 'later' ? scheduleProblem(startLocal) : null
  const canTest = checks.filter((check) => TEST_CHECKS.has(check.key)).every((check) => check.ok)
  const canLaunch =
    ready && !launch.isPending && startError === null && (missingText.length === 0 || skipMissing)

  const sendTest = () =>
    test.mutate(
      { id: campaign.id, recipient_id: current?.recipient_id },
      { onSuccess: announceTest, onError: testError },
    )

  const confirmLaunch = async () => {
    setConfirming(false)
    setLaunchProblem(null)
    const startAt = start === 'later' ? toUtcIso(startLocal) : null
    try {
      const launched = await launch.mutateAsync({
        id: campaign.id,
        version: campaign.version,
        start_at: startAt,
        skip_missing: skipMissing,
      })
      toast.success(
        launched.status === 'scheduled' && launched.start_at
          ? `Campaign scheduled for ${formatDateTime(launched.start_at)}`
          : 'Campaign launched. The first messages go out within a minute.',
      )
      onLaunched()
    } catch (error) {
      const code = errorCode(error)
      if (code === 'missing_variables') {
        setServerMissing(errorDetails<TMissingVariablesDetails>(error).variables ?? {})
        setLaunchProblem(
          'Some recipients have no value for a placeholder. Skip them or fix the list.',
        )
        return
      }
      if (code === 'version_conflict' || code === 'invalid_state') {
        void queryClient.invalidateQueries({ queryKey: campaignKeys.detail(campaign.id) })
      }
      const fields = Object.values(errorFields(error))
      setLaunchProblem(fields.length > 0 ? fields.join('. ') : errorMessage(error))
    }
  }

  const launchDescription = [
    `${pending} recipient${pending === 1 ? '' : 's'} at ${throttleLabel(campaign.throttle_per_minute)}, ${sendingTime(pending, campaign.throttle_per_minute)} if the daily cap allows.`,
    start === 'later' && startSummary(startLocal)
      ? `${startSummary(startLocal)}.`
      : 'Sending starts within a minute.',
    skipMissing && missingText.length > 0 ? 'Recipients missing a value are skipped.' : null,
    'The message cannot be edited after launch.',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <>
      <Card className={cn(PAGE_GUTTER, 'gap-0 py-0')}>
        <CardHeader className="border-b py-4">
          <CardTitle>Before you launch</CardTitle>
          <CardDescription>Everything here must be in place.</CardDescription>
          <CardAction>
            <Badge
              variant="outline"
              className={
                ready
                  ? 'border-success/30 bg-success/10 text-success'
                  : 'border-destructive/30 bg-destructive/10 text-destructive'
              }
            >
              {ready ? 'Ready' : `${checks.filter((check) => !check.ok).length} to fix`}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent className="py-3">
          <Checklist checks={checks} onEdit={onEdit} />
        </CardContent>
      </Card>

      <Card className={cn(PAGE_GUTTER, 'gap-0 py-0')}>
        <CardHeader className="border-b py-4">
          <CardTitle>Preview</CardTitle>
          <CardDescription>
            Exactly what the first recipients receive, with every placeholder filled in.
          </CardDescription>
          {items.length > 1 && (
            <CardAction>
              <ButtonGroup aria-label="Choose a recipient">
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Previous recipient"
                  disabled={index === 0}
                  onClick={() => setIndex((value) => Math.max(0, value - 1))}
                >
                  <ChevronLeftIcon />
                </Button>
                <ButtonGroupText className="h-7 tabular-nums">
                  {Math.min(index, items.length - 1) + 1} of {items.length}
                </ButtonGroupText>
                <Button
                  variant="outline"
                  size="icon-sm"
                  aria-label="Next recipient"
                  disabled={index >= items.length - 1}
                  onClick={() => setIndex((value) => Math.min(items.length - 1, value + 1))}
                >
                  <ChevronRightIcon />
                </Button>
              </ButtonGroup>
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="py-4">
          {pending === 0 ? (
            <EmptyState
              icon={UsersIcon}
              title="Nobody to preview yet"
              description="Add recipients to see their messages."
              action={
                <Button variant="outline" onClick={() => onEdit('recipients')}>
                  Add recipients
                </Button>
              }
            />
          ) : preview.isPending ? (
            <FieldGroup className="gap-3">
              <Skeleton className="h-6 w-2/3" />
              <Skeleton className="h-6 w-1/2" />
              <Skeleton className="h-48 w-full" />
            </FieldGroup>
          ) : preview.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not render the preview</AlertTitle>
              <AlertDescription>{errorMessage(preview.error)}</AlertDescription>
            </Alert>
          ) : current ? (
            <FieldGroup className="gap-3">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">To</dt>
                <dd className="font-mono text-xs leading-5 break-all">{current.to}</dd>
                <dt className="text-muted-foreground">Subject</dt>
                <dd className="break-words">{current.subject || '(no subject)'}</dd>
              </dl>
              {current.missing_variables.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <ItemDescription className="text-destructive text-xs">
                    No value for
                  </ItemDescription>
                  {current.missing_variables.map((name) => (
                    <Badge key={name} variant="destructive" className="font-mono">
                      {`{{${name}}}`}
                    </Badge>
                  ))}
                </div>
              )}
              <Item variant="muted" className="items-start">
                <ItemContent className="min-w-0">
                  <p className="font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
                    {current.body_text || '(empty message)'}
                  </p>
                </ItemContent>
              </Item>
            </FieldGroup>
          ) : (
            <ItemDescription>No pending recipients to preview.</ItemDescription>
          )}
        </CardContent>
        <CardFooter className="flex-wrap items-center gap-2 border-t">
          <FieldDescription className="mr-auto text-xs">
            {campaign.test_sent_at
              ? `Last test sent ${formatRelative(campaign.test_sent_at)}.`
              : `The test goes to ${settings?.user?.email ?? 'you'} with [Test] before the subject.`}
          </FieldDescription>
          <Button variant="outline" disabled={test.isPending || !canTest} onClick={sendTest}>
            {test.isPending ? <Spinner /> : <FlaskConicalIcon />}
            Send test to me
          </Button>
        </CardFooter>
      </Card>

      {missingText.length > 0 && (
        <Alert className={cn(PAGE_GUTTER, 'w-auto')}>
          <TriangleAlertIcon />
          <AlertTitle>Some recipients have no value for a placeholder</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-4">
              {missingText.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <Field orientation="horizontal" className="mt-2">
              <Switch
                id="campaign-skip-missing"
                checked={skipMissing}
                onCheckedChange={setSkipMissing}
              />
              <FieldLabel htmlFor="campaign-skip-missing" className="font-normal">
                Skip recipients with missing values
              </FieldLabel>
            </Field>
          </AlertDescription>
        </Alert>
      )}

      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <CardHeader className="border-b py-4">
          <CardTitle>When to send</CardTitle>
          <CardDescription>
            {estimateText(campaign.estimate)}. Sending {throttleLabel(campaign.throttle_per_minute)}
            , {hourlyLabel(campaign.throttle_per_minute)}.
          </CardDescription>
        </CardHeader>
        <CardContent className="py-4">
          <FieldGroup className="gap-4">
            <ButtonGroup aria-label="When to send" className="flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant={start === 'now' ? 'secondary' : 'outline'}
                aria-pressed={start === 'now'}
                onClick={() => setStart('now')}
              >
                <RocketIcon />
                Start now
              </Button>
              <Button
                type="button"
                size="sm"
                variant={start === 'later' ? 'secondary' : 'outline'}
                aria-pressed={start === 'later'}
                onClick={() => setStart('later')}
              >
                <CalendarClockIcon />
                Schedule
              </Button>
            </ButtonGroup>
            {start === 'later' && (
              <Field data-invalid={startTouched && startError !== null}>
                <FieldLabel htmlFor="campaign-start-at">Start at</FieldLabel>
                <Input
                  id="campaign-start-at"
                  type="datetime-local"
                  className="w-full sm:w-64"
                  min={minScheduleLocal()}
                  value={startLocal}
                  onChange={(event) => {
                    setStartLocal(event.target.value)
                    setStartTouched(true)
                  }}
                  aria-invalid={startTouched && startError !== null}
                />
                <FieldContent>
                  {startTouched && startError && <FieldError errors={[{ message: startError }]} />}
                  <FieldDescription>
                    {startSummary(startLocal) ?? 'Pick a date and time.'} Times are in{' '}
                    {localTimeZone()} ({utcOffsetLabel()}).
                  </FieldDescription>
                </FieldContent>
              </Field>
            )}
            {launchProblem && (
              <Alert variant="destructive">
                <CircleAlertIcon />
                <AlertTitle>Could not launch</AlertTitle>
                <AlertDescription>{launchProblem}</AlertDescription>
              </Alert>
            )}
          </FieldGroup>
        </CardContent>
        <CardFooter className="flex-wrap items-center gap-2 border-t">
          <FieldDescription className="mr-auto text-xs">
            {!ready
              ? 'Fix the checklist above first.'
              : missingText.length > 0 && !skipMissing
                ? 'Turn on skipping or fix the missing values first.'
                : `${pending} recipient${pending === 1 ? '' : 's'} ready${skipMissing && missingText.length > 0 ? ', minus those missing a value' : ''}.`}
          </FieldDescription>
          <Button disabled={!canLaunch} onClick={() => setConfirming(true)}>
            {launch.isPending ? (
              <Spinner />
            ) : start === 'later' ? (
              <CalendarClockIcon />
            ) : (
              <RocketIcon />
            )}
            {start === 'later' ? 'Schedule campaign' : 'Launch campaign'}
          </Button>
        </CardFooter>
      </Card>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={start === 'later' ? 'Schedule this campaign?' : 'Launch this campaign?'}
        description={launchDescription}
        confirmLabel={start === 'later' ? 'Schedule' : 'Launch'}
        onConfirm={() => void confirmLaunch()}
      />
    </>
  )
}
