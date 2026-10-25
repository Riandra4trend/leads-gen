import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BanIcon,
  MailIcon,
  MailOpenIcon,
  MoreHorizontalIcon,
  ReplyAllIcon,
  ReplyIcon,
  type LucideIcon,
} from 'lucide-react'
import { Fragment, useCallback, useState, type ComponentProps } from 'react'
import { toast } from 'sonner'
import { useReply, useUpdateInbound, type TInboundSummary } from '@/apis/inbox'
import { useCapability } from '@/apis/settings'
import { useAddSuppression } from '@/apis/suppressions'
import { useCompose } from '@/components/features/mail/compose/compose-provider'
import type { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { errorCode, errorMessage } from '@/libs/axios'

export type TInboundAction =
  'reply' | 'reply_all' | 'mark_read' | 'mark_unread' | 'archive' | 'unarchive' | 'suppress'

export const INBOUND_ACTION_COPY: Record<
  TInboundAction,
  { label: string; icon: LucideIcon; destructive?: boolean }
> = {
  reply: { label: 'Reply', icon: ReplyIcon },
  reply_all: { label: 'Reply all', icon: ReplyAllIcon },
  mark_read: { label: 'Mark as read', icon: MailOpenIcon },
  mark_unread: { label: 'Mark as unread', icon: MailIcon },
  archive: { label: 'Archive', icon: ArchiveIcon },
  unarchive: { label: 'Move to Inbox', icon: ArchiveRestoreIcon },
  suppress: { label: 'Suppress sender', icon: BanIcon, destructive: true },
}

export function senderAddress(message: TInboundSummary): string {
  return (message.from_address ?? message.envelope_from).trim().toLowerCase()
}

type TInboundActionsOptions = {
  onReplyStarted?: () => void
}

export function useInboundActions({ onReplyStarted }: TInboundActionsOptions = {}) {
  const { openCompose } = useCompose()
  const reply = useReply()
  const update = useUpdateInbound()
  const suppress = useAddSuppression()
  const [suppressing, setSuppressing] = useState<TInboundSummary | null>(null)
  const { mutate: startReply } = reply
  const { mutate: updateInbound } = update
  const { mutate: addSuppression } = suppress

  const execute = useCallback(
    (action: TInboundAction, message: TInboundSummary) => {
      const failed = (title: string) => (error: unknown) =>
        toast.error(title, { description: errorMessage(error) })
      switch (action) {
        case 'reply':
        case 'reply_all':
          startReply(
            { id: message.id, mode: action },
            {
              onSuccess: (draft) => {
                onReplyStarted?.()
                openCompose({ draftId: draft.id })
              },
              onError: failed('Could not start the reply'),
            },
          )
          return
        case 'mark_read':
        case 'mark_unread':
          updateInbound(
            { id: message.id, is_read: action === 'mark_read' },
            { onError: failed('Could not update the message') },
          )
          return
        case 'archive':
        case 'unarchive':
          updateInbound(
            { id: message.id, archived: action === 'archive' },
            {
              onSuccess: () => toast(action === 'archive' ? 'Archived' : 'Moved to Inbox'),
              onError: failed('Could not update the message'),
            },
          )
          return
        case 'suppress':
          setSuppressing(message)
      }
    },
    [onReplyStarted, openCompose, startReply, updateInbound],
  )

  const confirmSuppress = () => {
    if (!suppressing) {
      return
    }
    const address = senderAddress(suppressing)
    setSuppressing(null)
    addSuppression(
      { address, detail: 'Suppressed from the inbox' },
      {
        onSuccess: () => toast(`${address} will not receive mail from Leads Gen`),
        onError: (error) =>
          errorCode(error) === 'duplicate'
            ? toast(`${address} is already suppressed`)
            : toast.error('Could not suppress the sender', { description: errorMessage(error) }),
      },
    )
  }

  const confirmProps: ComponentProps<typeof ConfirmDialog> = {
    open: suppressing !== null,
    onOpenChange: (open) => {
      if (!open) {
        setSuppressing(null)
      }
    },
    title: 'Suppress this sender?',
    description: suppressing
      ? `Leads Gen will not send mail to ${senderAddress(suppressing)} until it is removed in Settings.`
      : '',
    confirmLabel: 'Suppress',
    destructive: true,
    onConfirm: confirmSuppress,
  }

  return { execute, confirmProps, pending: reply.isPending || update.isPending }
}

export function inboundActionsFor(
  message: TInboundSummary,
  suppressions: boolean,
): TInboundAction[] {
  const actions: TInboundAction[] = [
    'reply',
    message.is_read ? 'mark_unread' : 'mark_read',
    message.archived ? 'unarchive' : 'archive',
  ]
  if (suppressions) {
    actions.push('suppress')
  }
  return actions
}

type TInboundActionsMenuProps = {
  message: TInboundSummary
  onAction: (action: TInboundAction, message: TInboundSummary) => void
}

export function InboundActionsMenu({ message, onAction }: TInboundActionsMenuProps) {
  const suppressions = useCapability('suppressions')
  const actions = inboundActionsFor(message, suppressions)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${message.subject || 'message'}`}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto min-w-44"
        onClick={(event) => event.stopPropagation()}
      >
        {actions.map((action) => {
          const { label, icon: Icon, destructive } = INBOUND_ACTION_COPY[action]
          return destructive ? (
            <Fragment key={action}>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => onAction(action, message)}>
                <Icon />
                {label}
              </DropdownMenuItem>
            </Fragment>
          ) : (
            <DropdownMenuItem key={action} onSelect={() => onAction(action, message)}>
              <Icon />
              {label}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
