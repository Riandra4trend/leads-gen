import { PaperclipIcon, ReplyIcon, TriangleAlertIcon } from 'lucide-react'
import type { TInboundSummary } from '@/apis/inbox'
import { TimeCell } from '@/components/features/shared/time-cell'
import type { TColumnDef } from '@/components/features/shared/data-table/features'
import { Badge } from '@/components/ui/badge'
import { ButtonGroup } from '@/components/ui/button-group'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { InboundActionsMenu, type TInboundAction } from './inbox-actions'

export function senderLabel(message: TInboundSummary): string {
  return message.from_name || message.from_address || message.envelope_from
}

export function inboxColumns(
  onAction: (action: TInboundAction, message: TInboundSummary) => void,
): TColumnDef<TInboundSummary>[] {
  return [
    {
      id: 'sender',
      enableSorting: false,
      header: 'From',
      cell: ({ row }) => (
        <Item size="xs" className="min-w-40 p-0">
          <ItemMedia>
            <span
              className={cn(
                'size-2 rounded-full',
                row.original.is_read ? 'bg-transparent' : 'bg-primary',
              )}
              aria-label={row.original.is_read ? undefined : 'Unread'}
            />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle
              className={cn('max-w-48 truncate', !row.original.is_read && 'font-semibold')}
            >
              {senderLabel(row.original)}
            </ItemTitle>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'subject',
      enableSorting: false,
      header: 'Subject',
      cell: ({ row }) => (
        <Item size="xs" className="min-w-56 p-0">
          <ItemContent className="min-w-0">
            <ItemTitle
              className={cn('max-w-md truncate', !row.original.is_read && 'font-semibold')}
            >
              {row.original.subject || '(no subject)'}
            </ItemTitle>
            <ItemDescription className="line-clamp-1 max-w-md">
              {row.original.snippet}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'to',
      enableSorting: false,
      header: 'Sent to',
      cell: ({ row }) => (
        <Badge variant="outline" className="max-w-48 truncate font-mono">
          {row.original.envelope_to}
        </Badge>
      ),
    },
    {
      id: 'flags',
      enableSorting: false,
      header: () => <ItemDescription className="sr-only">Details</ItemDescription>,
      cell: ({ row }) => (
        <ButtonGroup className="text-muted-foreground items-center gap-1.5 [&_svg]:size-3.5">
          {row.original.attachment_count > 0 && (
            <PaperclipIcon aria-label={`${row.original.attachment_count} attachments`} />
          )}
          {row.original.replied && <ReplyIcon aria-label="Replied" />}
          {row.original.forward_status === 'failed' && (
            <Tooltip>
              <TooltipTrigger asChild>
                <TriangleAlertIcon className="text-destructive" aria-label="Not forwarded" />
              </TooltipTrigger>
              <TooltipContent>Not forwarded to Gmail</TooltipContent>
            </Tooltip>
          )}
        </ButtonGroup>
      ),
    },
    {
      id: 'received_at',
      enableSorting: false,
      header: 'Received',
      cell: ({ row }) => <TimeCell iso={row.original.received_at} />,
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <ItemDescription className="sr-only">Actions</ItemDescription>,
      cell: ({ row }) => <InboundActionsMenu message={row.original} onAction={onAction} />,
    },
  ]
}
