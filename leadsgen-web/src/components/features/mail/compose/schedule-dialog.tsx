import { useForm } from '@tanstack/react-form'
import { CalendarClockIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import {
  daysUntilWeekday,
  formatShortDate,
  formatTime,
  isDateTimeLocalValue,
  localTimeZone,
  localValueAtHour,
  localValueIn,
  minScheduleLocal,
  toUtcIso,
  utcOffsetLabel,
} from '@/libs/datetime'
import { toFieldErrors } from '@/libs/form'
import { scheduleSchema } from './compose-schema'

const MONDAY = 1
const MORNING_HOUR = 8

function quickPicks() {
  return [
    { label: 'In 1 hour', value: localValueIn(60) },
    { label: 'Tomorrow 08:00', value: localValueAtHour(1, MORNING_HOUR) },
    { label: 'Monday 08:00', value: localValueAtHour(daysUntilWeekday(MONDAY), MORNING_HOUR) },
  ]
}

export function scheduleSummary(localValue: string): string | null {
  if (!isDateTimeLocalValue(localValue)) {
    return null
  }
  const iso = toUtcIso(localValue)
  return `Sends ${formatShortDate(iso)} at ${formatTime(iso)} ${localTimeZone()} (${formatTime(iso, 'UTC')} UTC)`
}

type TScheduleDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  pending: boolean
  onSchedule: (scheduledAt: string) => void
}

export function ScheduleDialog({ open, onOpenChange, pending, onSchedule }: TScheduleDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Schedule send</DialogTitle>
          <DialogDescription>
            Times are in {localTimeZone()} ({utcOffsetLabel()}).
          </DialogDescription>
        </DialogHeader>
        {open && <ScheduleForm pending={pending} onSchedule={onSchedule} />}
      </DialogContent>
    </Dialog>
  )
}

function ScheduleForm({
  pending,
  onSchedule,
}: Omit<TScheduleDialogProps, 'open' | 'onOpenChange'>) {
  const picks = quickPicks()
  const form = useForm({
    defaultValues: { at: picks[1].value },
    validators: { onSubmit: scheduleSchema },
    onSubmit: ({ value }) => onSchedule(toUtcIso(value.at)),
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
    >
      <form.Field name="at">
        {(field) => (
          <FieldGroup className="gap-4">
            <ButtonGroup className="flex-wrap gap-2" aria-label="Quick picks">
              {picks.map((pick) => (
                <Button
                  key={pick.label}
                  type="button"
                  variant={field.state.value === pick.value ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => field.handleChange(pick.value)}
                >
                  {pick.label}
                </Button>
              ))}
            </ButtonGroup>
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor="schedule-at">Date and time</FieldLabel>
              <Input
                id="schedule-at"
                type="datetime-local"
                min={minScheduleLocal()}
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-invalid={field.state.meta.errors.length > 0}
              />
              <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              {scheduleSummary(field.state.value) && (
                <FieldDescription>{scheduleSummary(field.state.value)}</FieldDescription>
              )}
            </Field>
          </FieldGroup>
        )}
      </form.Field>
      <DialogFooter className="mt-4">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner /> : <CalendarClockIcon />}
          Schedule
        </Button>
      </DialogFooter>
    </form>
  )
}
