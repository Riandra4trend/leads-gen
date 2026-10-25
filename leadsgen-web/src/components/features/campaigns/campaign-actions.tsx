import {
  BanIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  SquareArrowOutUpRightIcon,
  Trash2Icon,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useState, type ComponentProps } from 'react'
import { toast } from 'sonner'
import {
  useCancelCampaign,
  usePauseCampaign,
  useRemoveCampaign,
  useResumeCampaign,
  type TCampaignSummary,
} from '@/apis/campaigns'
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
import {
  AUTO_PAUSE_COPY,
  campaignActions,
  isAutoPaused,
  type TCampaignAction,
} from './campaign-builder'

type TConfirmAction = { action: 'cancel' | 'delete' | 'resume'; campaign: TCampaignSummary }

export const CAMPAIGN_ACTION_COPY: Record<
  TCampaignAction,
  { label: string; icon: LucideIcon; destructive?: boolean }
> = {
  pause: { label: 'Pause', icon: PauseIcon },
  resume: { label: 'Resume', icon: PlayIcon },
  cancel: { label: 'Cancel campaign', icon: BanIcon, destructive: true },
  delete: { label: 'Delete draft', icon: Trash2Icon, destructive: true },
}

function confirmCopy(confirming: TConfirmAction | null) {
  if (confirming?.action === 'delete') {
    return {
      title: 'Delete this draft?',
      description: 'The campaign and its recipient list are removed. This cannot be undone.',
      confirmLabel: 'Delete draft',
      destructive: true,
    }
  }
  if (confirming?.action === 'resume') {
    const reason = confirming.campaign.paused_reason
    const detail =
      reason === 'complaint' || reason === 'bounce_rate' ? AUTO_PAUSE_COPY[reason].description : ''
    return {
      title: 'Resume this campaign?',
      description: `${detail} Resuming confirms you checked.`.trim(),
      confirmLabel: 'Resume sending',
      destructive: false,
    }
  }
  return {
    title: 'Cancel this campaign?',
    description:
      'Recipients who have not been sent to yet are skipped. Messages already on their way still go out. This cannot be undone.',
    confirmLabel: 'Cancel campaign',
    destructive: true,
  }
}

type TCampaignActionsOptions = {
  onDeleted?: (campaign: TCampaignSummary) => void
}

export function useCampaignActions({ onDeleted }: TCampaignActionsOptions = {}) {
  const pause = usePauseCampaign()
  const resume = useResumeCampaign()
  const cancel = useCancelCampaign()
  const remove = useRemoveCampaign()
  const [confirming, setConfirming] = useState<TConfirmAction | null>(null)

  const failed = useCallback(
    (title: string) => (error: unknown) => toast.error(title, { description: errorMessage(error) }),
    [],
  )

  const { mutate: pauseCampaign } = pause
  const { mutate: resumeCampaign } = resume
  const { mutate: cancelCampaign } = cancel
  const { mutate: removeCampaign } = remove

  const execute = useCallback(
    (action: TCampaignAction, campaign: TCampaignSummary) => {
      switch (action) {
        case 'pause':
          pauseCampaign(campaign.id, {
            onSuccess: () => toast('Campaign paused'),
            onError: failed('Could not pause the campaign'),
          })
          return
        case 'resume':
          if (isAutoPaused(campaign)) {
            setConfirming({ action, campaign })
            return
          }
          resumeCampaign(
            { id: campaign.id },
            {
              onSuccess: () => toast('Campaign resumed'),
              onError: failed('Could not resume the campaign'),
            },
          )
          return
        case 'cancel':
        case 'delete':
          setConfirming({ action, campaign })
      }
    },
    [failed, pauseCampaign, resumeCampaign],
  )

  const confirm = () => {
    if (!confirming) {
      return
    }
    const { action, campaign } = confirming
    setConfirming(null)
    if (action === 'resume') {
      resumeCampaign(
        { id: campaign.id, acknowledge: true },
        {
          onSuccess: () => toast('Campaign resumed'),
          onError: failed('Could not resume the campaign'),
        },
      )
      return
    }
    if (action === 'cancel') {
      cancelCampaign(campaign.id, {
        onSuccess: () => toast('Campaign canceled'),
        onError: failed('Could not cancel the campaign'),
      })
      return
    }
    removeCampaign(campaign.id, {
      onSuccess: () => {
        toast('Draft deleted')
        onDeleted?.(campaign)
      },
      onError: failed('Could not delete the draft'),
    })
  }

  const confirmProps: ComponentProps<typeof ConfirmDialog> = {
    open: confirming !== null,
    onOpenChange: (open) => {
      if (!open) {
        setConfirming(null)
      }
    },
    ...confirmCopy(confirming),
    onConfirm: confirm,
  }

  const pending = pause.isPending || resume.isPending || cancel.isPending || remove.isPending

  return { execute, confirmProps, pending }
}

type TCampaignActionsMenuProps = {
  campaign: TCampaignSummary
  onOpen: (campaign: TCampaignSummary) => void
  onAction: (action: TCampaignAction, campaign: TCampaignSummary) => void
}

export function CampaignActionsMenu({ campaign, onOpen, onAction }: TCampaignActionsMenuProps) {
  const actions = campaignActions(campaign.status)
  const regular = actions.filter((action) => !CAMPAIGN_ACTION_COPY[action].destructive)
  const destructive = actions.filter((action) => CAMPAIGN_ACTION_COPY[action].destructive)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${campaign.name}`}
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
        <DropdownMenuItem onSelect={() => onOpen(campaign)}>
          <SquareArrowOutUpRightIcon />
          Open
        </DropdownMenuItem>
        {regular.map((action) => {
          const { label, icon: Icon } = CAMPAIGN_ACTION_COPY[action]
          return (
            <DropdownMenuItem key={action} onSelect={() => onAction(action, campaign)}>
              <Icon />
              {label}
            </DropdownMenuItem>
          )
        })}
        {destructive.length > 0 && <DropdownMenuSeparator />}
        {destructive.map((action) => {
          const { label, icon: Icon } = CAMPAIGN_ACTION_COPY[action]
          return (
            <DropdownMenuItem
              key={action}
              variant="destructive"
              onSelect={() => onAction(action, campaign)}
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
