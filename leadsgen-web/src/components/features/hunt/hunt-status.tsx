import { CheckCircle2Icon, CircleAlertIcon, CircleStopIcon, OctagonXIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useCancelHunt, type THuntRun } from '@/apis/hunt'
import { useCapability } from '@/apis/settings'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Progress } from '@/components/ui/progress'
import { Spinner } from '@/components/ui/spinner'
import { errorMessage } from '@/libs/axios'

export const HUNT_CANCELED = 'hunt canceled'

export const BACKGROUND_HUNT_COPY =
  'Hunts run in the background, about 2 startups per minute; you can close this tab.'

function StateBadge({ run }: { run: THuntRun }) {
  if (run.running) {
    return (
      <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary">
        <Spinner />
        Running
      </Badge>
    )
  }
  if (run.error === HUNT_CANCELED) {
    return (
      <Badge variant="outline" className="text-muted-foreground">
        <OctagonXIcon />
        Stopped
      </Badge>
    )
  }
  if (run.error) {
    return (
      <Badge variant="outline" className="border-destructive/30 bg-destructive/10 text-destructive">
        <CircleAlertIcon />
        Failed
      </Badge>
    )
  }
  return (
    <Badge variant="outline" className="border-success/30 bg-success/10 text-success">
      <CheckCircle2Icon />
      Finished
    </Badge>
  )
}

export function HuntStatus({ run, className }: { run: THuntRun; className?: string }) {
  const background = useCapability('hunt_control')
  const cancel = useCancelHunt()
  const [confirmStop, setConfirmStop] = useState(false)
  const criteria = run.criteria
  if (!criteria) {
    return null
  }
  const processed = run.events.filter((event) => event.outcome.kind !== 'already_processed').length
  const target = Math.min(criteria.limit ?? run.discovered ?? 0, run.discovered ?? Infinity)
  const percent = target > 0 ? Math.min(100, Math.round((processed / target) * 100)) : 0
  const summary = [
    criteria.batch,
    `team ${criteria.team_size.min}-${criteria.team_size.max}`,
    criteria.industry,
    criteria.dry_run ? 'dry run' : 'live send',
  ]
    .filter(Boolean)
    .join(' · ')

  const stop = () => {
    setConfirmStop(false)
    cancel.mutate(undefined, {
      onSuccess: () => toast('Hunt stopped'),
      onError: (error) =>
        toast.error('Could not stop the hunt', { description: errorMessage(error) }),
    })
  }

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Current run</CardTitle>
        <CardDescription>{summary}</CardDescription>
        <CardAction className="flex items-center gap-2">
          <StateBadge run={run} />
          {background && run.running && (
            <Button
              variant="outline"
              size="sm"
              className="text-destructive hover:text-destructive"
              disabled={cancel.isPending}
              onClick={() => setConfirmStop(true)}
            >
              {cancel.isPending ? <Spinner /> : <CircleStopIcon />}
              Stop
            </Button>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Field>
          <FieldLabel htmlFor="hunt-progress" className="tabular-nums">
            {processed} of {target} processed
          </FieldLabel>
          <Progress id="hunt-progress" value={run.running || run.report ? percent : 0} />
          {run.discovered !== null && (
            <FieldDescription className="tabular-nums">
              {run.discovered} startups matched in the batch
            </FieldDescription>
          )}
          {background && run.running && <FieldDescription>{BACKGROUND_HUNT_COPY}</FieldDescription>}
        </Field>
        {run.error === HUNT_CANCELED ? (
          <Alert>
            <OctagonXIcon />
            <AlertTitle>Hunt stopped</AlertTitle>
            <AlertDescription>
              Startups processed before the stop stay in Applications.
            </AlertDescription>
          </Alert>
        ) : (
          run.error && (
            <Alert variant="destructive">
              <AlertTitle>Hunt failed</AlertTitle>
              <AlertDescription>{run.error}</AlertDescription>
            </Alert>
          )
        )}
        {run.report?.daily_limit_reached && (
          <Alert>
            <CircleAlertIcon />
            <AlertTitle>Daily send limit reached</AlertTitle>
            <AlertDescription>Run the hunt again tomorrow to continue.</AlertDescription>
          </Alert>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title="Stop this hunt?"
        description="No more startups are processed. Startups already handled stay recorded, and an email already being sent still goes out."
        confirmLabel="Stop hunt"
        destructive
        onConfirm={stop}
      />
    </Card>
  )
}
