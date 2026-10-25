import { CalendarClockIcon, SendIcon, Trash2Icon } from 'lucide-react'
import type { TQuotaSummary } from '@/apis/settings'
import { Button } from '@/components/ui/button'
import { FieldDescription } from '@/components/ui/field'
import { SheetFooter } from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import type { TAutosaveStatus } from './use-draft-autosave'

const STATUS_LABELS: Record<TAutosaveStatus, string> = {
  idle: 'Saved as a draft once you start typing',
  pending: 'Unsaved changes',
  saving: 'Saving',
  saved: 'Draft saved',
  error: 'Could not save the draft',
  conflict: 'Not saved',
}

type TSendActionsProps = {
  status: TAutosaveStatus
  quota: TQuotaSummary | undefined
  blocker: string | null
  sending: boolean
  scheduling: boolean
  onDiscard: () => void
  onSchedule: () => void
  onSend: () => void
}

export function SendActions({
  status,
  quota,
  blocker,
  sending,
  scheduling,
  onDiscard,
  onSchedule,
  onSend,
}: TSendActionsProps) {
  const busy = sending || scheduling
  return (
    <SheetFooter className="flex-row flex-wrap items-center border-t">
      <FieldDescription
        className={cn(
          'mr-auto text-xs',
          (blocker || status === 'error' || status === 'conflict') && 'text-destructive',
        )}
      >
        {blocker ?? STATUS_LABELS[status]}
        {quota && !blocker && (
          <span className={cn(quota.remaining <= 0 && 'text-destructive')}>
            {` · ${quota.remaining} left today`}
          </span>
        )}
      </FieldDescription>
      <Button type="button" variant="ghost" disabled={busy} onClick={onDiscard}>
        <Trash2Icon />
        Discard
      </Button>
      <Button type="button" variant="outline" disabled={busy} onClick={onSchedule}>
        {scheduling ? <Spinner /> : <CalendarClockIcon />}
        Schedule
      </Button>
      <Button type="button" disabled={busy || blocker !== null} onClick={onSend}>
        {sending ? <Spinner /> : <SendIcon />}
        Send
      </Button>
    </SheetFooter>
  )
}
