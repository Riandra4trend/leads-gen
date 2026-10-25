import { PaperclipIcon } from 'lucide-react'
import type { TMessageSummary } from '@/apis/messages'
import type { TColumnDef } from '@/components/features/shared/data-table/features'
import { TimeCell } from '@/components/features/shared/time-cell'
import { Badge } from '@/components/ui/badge'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { MessageActionsMenu, type TMessageAction } from './message-actions'
import { KIND_LABELS, MessageStatusBadge } from './message-status-badge'

export type TMessageListBox = 'drafts' | 'scheduled' | 'sent' | 'outbox' | 'failed'

const TIME_COLUMNS: Record<
  TMessageListBox,
  { header: string; value: (message: TMessageSummary) => string | null }
> = {
  drafts: { header: 'Edited', value: (message) => message.updated_at },
  scheduled: { header: 'Sends', value: (message) => message.scheduled_at },
  sent: { header: 'Sent', value: (message) => message.sent_at },
  outbox: { header: 'Next attempt', value: (message) => message.next_attempt_at },
  failed: { header: 'Failed', value: (message) => message.failed_at ?? message.updated_at },
}

function recipientSummary(message: TMessageSummary): string {
  const others = message.to.length - 1 + message.cc_count + message.bcc_count
  const first = message.to[0] ?? 'No recipients'
  return others > 0 ? `${first} +${others}` : first
}

function authorOf(message: TMessageSummary): string {
  if (!message.created_by) {
    return 'System'
  }
  return message.created_by.name || message.created_by.email.split('@')[0]
}

export function messageColumns(
  box: TMessageListBox,
  onAction: (action: TMessageAction, message: TMessageSummary) => void,
): TColumnDef<TMessageSummary>[] {
  const time = TIME_COLUMNS[box]
  const columns: TColumnDef<TMessageSummary>[] = [
    {
      id: 'recipients',
      enableSorting: false,
      header: 'To',
      cell: ({ row }) => (
        <ItemDescription className="text-foreground max-w-44 truncate font-mono text-xs">
          {recipientSummary(row.original)}
        </ItemDescription>
      ),
    },
    {
      id: 'subject',
      enableSorting: false,
      header: 'Subject',
      cell: ({ row }) => (
        <Item size="xs" className="min-w-48 p-0">
          <ItemContent className="min-w-0">
            <ItemTitle className="max-w-xs truncate">
              {row.original.subject || '(no subject)'}
              {row.original.attachment_count > 0 && (
                <PaperclipIcon className="text-muted-foreground size-3.5 shrink-0" />
              )}
            </ItemTitle>
            <ItemDescription className="line-clamp-1 max-w-xs">
              {box === 'failed' && row.original.last_error
                ? row.original.last_error
                : row.original.snippet}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
  ]
  if (box !== 'drafts') {
    columns.push({
      id: 'from',
      enableSorting: false,
      header: 'From',
      cell: ({ row }) => (
        <ItemDescription className="max-w-40 truncate font-mono text-xs">
          {row.original.from_address || '-'}
        </ItemDescription>
      ),
    })
  }
  if (box !== 'drafts' && box !== 'scheduled') {
    columns.push({
      id: 'status',
      enableSorting: false,
      header: 'Status',
      cell: ({ row }) => <MessageStatusBadge message={row.original} />,
    })
  }
  columns.push(
    {
      id: 'time',
      enableSorting: false,
      header: time.header,
      cell: ({ row }) => <TimeCell iso={time.value(row.original)} />,
    },
    {
      id: 'origin',
      enableSorting: false,
      header: 'Source',
      cell: ({ row }) => (
        <Item size="xs" className="p-0">
          <ItemContent className="items-start">
            {row.original.campaign ? (
              <Badge variant="secondary" className="max-w-36 justify-start">
                <span className="truncate">{row.original.campaign.name}</span>
              </Badge>
            ) : (
              <Badge variant="outline" className="text-muted-foreground">
                {KIND_LABELS[row.original.kind]}
              </Badge>
            )}
            <ItemDescription className="whitespace-nowrap">
              by {authorOf(row.original)}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <ItemDescription className="sr-only">Actions</ItemDescription>,
      cell: ({ row }) => <MessageActionsMenu message={row.original} onAction={onAction} />,
    },
  )
  return columns
}
