import { useNavigate } from '@tanstack/react-router'
import {
  BanIcon,
  CopyIcon,
  MoreHorizontalIcon,
  PencilIcon,
  RotateCcwIcon,
  SendIcon,
  Trash2Icon,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useState, type ComponentProps } from 'react'
import { toast } from 'sonner'
import {
  useCancelMessage,
  useDuplicateMessage,
  useRemoveMessage,
  useRetryMessage,
  useSendMessage,
  type TMessageSummary,
} from '@/apis/messages'
import { useCompose } from '@/components/features/mail/compose/compose-provider'
import { announceDispatch, type TMailFolder } from '@/components/features/mail/compose/send-results'
import type { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { errorMessage } from '@/libs/axios'

export type TMessageAction =
  'open' | 'send_now' | 'edit' | 'cancel' | 'retry' | 'duplicate' | 'delete'

type TConfirmAction = { action: 'cancel' | 'delete'; message: TMessageSummary }

export const ACTION_COPY: Record<
  TMessageAction,
  { label: string; icon: LucideIcon; destructive?: boolean }
> = {
  open: { label: 'Open draft', icon: PencilIcon },
  send_now: { label: 'Send now', icon: SendIcon },
  edit: { label: 'Edit', icon: PencilIcon },
  cancel: { label: 'Cancel send', icon: BanIcon, destructive: true },
  retry: { label: 'Retry', icon: RotateCcwIcon },
  duplicate: { label: 'Duplicate as draft', icon: CopyIcon },
  delete: { label: 'Delete', icon: Trash2Icon, destructive: true },
}

const EDITABLE_KINDS = new Set(['compose', 'reply'])

export function actionsFor(message: TMessageSummary): TMessageAction[] {
  switch (message.status) {
    case 'draft':
      return ['open', 'duplicate', 'delete']
    case 'scheduled':
      return EDITABLE_KINDS.has(message.kind)
        ? ['send_now', 'edit', 'cancel', 'duplicate']
        : ['send_now', 'cancel', 'duplicate']
    case 'queued':
      return ['cancel', 'duplicate']
    case 'failed':
      return message.failure_class === 'suppressed' ? ['duplicate'] : ['retry', 'duplicate']
    case 'canceled':
      return ['duplicate', 'delete']
    case 'sending':
    case 'sent':
      return ['duplicate']
  }
}

type TMessageActionsOptions = {
  onSettled?: (action: TMessageAction, message: TMessageSummary) => void
}

export function useMessageActions({ onSettled }: TMessageActionsOptions = {}) {
  const navigate = useNavigate()
  const { openCompose } = useCompose()
  const send = useSendMessage()
  const cancel = useCancelMessage()
  const retry = useRetryMessage()
  const duplicate = useDuplicateMessage()
  const remove = useRemoveMessage()
  const [confirming, setConfirming] = useState<TConfirmAction | null>(null)

  const openFolder = useCallback(
    (folder: TMailFolder) => void navigate({ to: '/mail/sent', search: { tab: folder } }),
    [navigate],
  )

  const failed = useCallback(
    (title: string) => (error: unknown) => toast.error(title, { description: errorMessage(error) }),
    [],
  )

  const { mutate: sendMessage } = send
  const { mutate: cancelMessage } = cancel
  const { mutate: retryMessage } = retry
  const { mutate: duplicateMessage } = duplicate
  const { mutate: removeMessage } = remove

  const execute = useCallback(
    (action: TMessageAction, message: TMessageSummary) => {
      switch (action) {
        case 'open':
          openCompose({ draftId: message.id })
          return
        case 'send_now':
          sendMessage(
            { id: message.id, version: message.version, scheduled_at: null },
            {
              onSuccess: (result) => announceDispatch(result, openFolder),
              onError: failed('Could not send the message'),
            },
          )
          return
        case 'edit':
          cancelMessage(
            { id: message.id, to_draft: true },
            {
              onSuccess: (draft) => {
                onSettled?.(action, message)
                openCompose({ draftId: draft.id })
              },
              onError: failed('Could not edit the message'),
            },
          )
          return
        case 'retry':
          retryMessage(message.id, {
            onSuccess: () => toast('Queued for another attempt'),
            onError: failed('Could not retry the message'),
          })
          return
        case 'duplicate':
          duplicateMessage(message.id, {
            onSuccess: (draft) => {
              toast('Draft created')
              openCompose({ draftId: draft.id })
            },
            onError: failed('Could not duplicate the message'),
          })
          return
        case 'cancel':
        case 'delete':
          setConfirming({ action, message })
      }
    },
    [
      cancelMessage,
      duplicateMessage,
      failed,
      onSettled,
      openCompose,
      openFolder,
      retryMessage,
      sendMessage,
    ],
  )

  const confirm = () => {
    if (!confirming) {
      return
    }
    const { action, message } = confirming
    setConfirming(null)
    if (action === 'cancel') {
      cancelMessage(
        { id: message.id },
        {
          onSuccess: () => toast('Send canceled'),
          onError: failed('Could not cancel the message'),
        },
      )
      return
    }
    removeMessage(message.id, {
      onSuccess: () => {
        toast('Message deleted')
        onSettled?.(action, message)
      },
      onError: failed('Could not delete the message'),
    })
  }

  const confirmProps: ComponentProps<typeof ConfirmDialog> = {
    open: confirming !== null,
    onOpenChange: (open) => {
      if (!open) {
        setConfirming(null)
      }
    },
    title: confirming?.action === 'delete' ? 'Delete this message?' : 'Cancel this send?',
    description:
      confirming?.action === 'delete'
        ? 'It is removed for everyone. This cannot be undone.'
        : 'The message will not be sent. You can duplicate it later as a new draft.',
    confirmLabel: confirming?.action === 'delete' ? 'Delete' : 'Cancel send',
    destructive: true,
    onConfirm: confirm,
  }

  const pending =
    send.isPending || cancel.isPending || retry.isPending || duplicate.isPending || remove.isPending

  return { execute, confirmProps, pending }
}

type TMessageActionsMenuProps = {
  message: TMessageSummary
  onAction: (action: TMessageAction, message: TMessageSummary) => void
}

export function MessageActionsMenu({ message, onAction }: TMessageActionsMenuProps) {
  const actions = actionsFor(message)
  const regular = actions.filter((action) => !ACTION_COPY[action].destructive)
  const destructive = actions.filter((action) => ACTION_COPY[action].destructive)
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
        {regular.map((action) => {
          const { label, icon: Icon } = ACTION_COPY[action]
          return (
            <DropdownMenuItem key={action} onSelect={() => onAction(action, message)}>
              <Icon />
              {label}
            </DropdownMenuItem>
          )
        })}
        {regular.length > 0 && destructive.length > 0 && <DropdownMenuSeparator />}
        {destructive.map((action) => {
          const { label, icon: Icon } = ACTION_COPY[action]
          return (
            <DropdownMenuItem
              key={action}
              variant="destructive"
              onSelect={() => onAction(action, message)}
            >
              <Icon />
              {label}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
