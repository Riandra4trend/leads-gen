import { toast } from 'sonner'
import type { TDailyCapDetails, TSendResult } from '@/apis/messages'
import { errorCode, errorDetails, errorFields, errorMessage } from '@/libs/axios'
import { formatDateTime } from '@/libs/datetime'

export type TSendError =
  | { kind: 'fields'; message: string; fields: Record<string, string> }
  | { kind: 'suppressed'; message: string; addresses: string[] }
  | { kind: 'daily_cap'; message: string; resetsAt: string | null }
  | { kind: 'not_configured'; message: string }
  | { kind: 'conflict'; message: string }
  | { kind: 'other'; message: string }

export type TMailFolder = 'outbox' | 'failed'

export function sendErrorFrom(error: unknown): TSendError {
  const message = errorMessage(error)
  switch (errorCode(error)) {
    case 'validation_failed':
      return { kind: 'fields', message, fields: errorFields(error) }
    case 'suppressed_recipient':
      return {
        kind: 'suppressed',
        message,
        addresses: errorDetails<{ addresses: string[] }>(error).addresses ?? [],
      }
    case 'daily_cap_reached':
      return {
        kind: 'daily_cap',
        message,
        resetsAt: errorDetails<TDailyCapDetails>(error).resets_at ?? null,
      }
    case 'not_configured':
      return { kind: 'not_configured', message }
    case 'version_conflict':
    case 'invalid_state':
      return { kind: 'conflict', message }
    default:
      return { kind: 'other', message }
  }
}

function recipientsLabel(to: string[]): string {
  if (to.length === 0) {
    return 'the recipients'
  }
  return to.length === 1 ? to[0] : `${to[0]} and ${to.length - 1} more`
}

export function announceDispatch(
  { message, dispatch }: TSendResult,
  openFolder: (folder: TMailFolder) => void,
): void {
  switch (dispatch.state) {
    case 'sent':
      toast.success(`Sent to ${recipientsLabel(message.to)}`)
      return
    case 'scheduled':
      toast(
        message.scheduled_at
          ? `Scheduled for ${formatDateTime(message.scheduled_at)}`
          : 'Message scheduled',
      )
      return
    case 'queued':
      toast('Message queued', {
        description: dispatch.detail ?? 'It is retried automatically.',
        action: { label: 'View outbox', onClick: () => openFolder('outbox') },
      })
      return
    case 'failed':
      toast.error('Message failed', {
        description: dispatch.detail ?? undefined,
        action: { label: 'View failed', onClick: () => openFolder('failed') },
      })
  }
}
