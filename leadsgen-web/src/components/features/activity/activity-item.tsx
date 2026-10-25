import { Link } from '@tanstack/react-router'
import {
  BotIcon,
  HistoryIcon,
  InboxIcon,
  KeyRoundIcon,
  MegaphoneIcon,
  RadarIcon,
  SendIcon,
  SettingsIcon,
  WebhookIcon,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'
import type { TActivity } from '@/apis/activity'
import { hasCapability, useSettings, type TCapability } from '@/apis/settings'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime, formatTime, formatUtcDateTime } from '@/libs/datetime'
import { actorName, initialsOf, subjectRemoved } from './activity-feed'

const CATEGORY_ICONS: Record<string, LucideIcon> = {
  auth: KeyRoundIcon,
  mail: SendIcon,
  inbox: InboxIcon,
  campaign: MegaphoneIcon,
  outreach: RadarIcon,
  settings: SettingsIcon,
}

const LINK_CLASS = 'text-primary underline-offset-4 hover:underline'

function SubjectLink({ item }: { item: TActivity }): ReactNode {
  const { data: settings } = useSettings()
  const allowed = (capability: TCapability) => hasCapability(settings, capability)
  const id = item.subject_id
  if (subjectRemoved(item)) {
    return null
  }
  if (item.subject_type === 'hunt') {
    return (
      <Link to="/hunt" className={LINK_CLASS}>
        Auto hunt
      </Link>
    )
  }
  if (item.subject_type === 'profile') {
    return allowed('profile') ? (
      <Link to="/settings/profile" className={LINK_CLASS}>
        Outreach profile
      </Link>
    ) : null
  }
  if (item.subject_type === 'config') {
    return allowed('mail') ? (
      <Link to="/settings/sending" className={LINK_CLASS}>
        Sending settings
      </Link>
    ) : null
  }
  if (!id) {
    return null
  }
  switch (item.subject_type) {
    case 'inbound':
      return allowed('inbox') ? (
        <Link to="/mail/inbox" search={{ id }} className={LINK_CLASS}>
          Open message
        </Link>
      ) : null
    case 'message':
      return allowed('mail') ? (
        <Link to="/mail/sent" search={{ id }} className={LINK_CLASS}>
          Open message
        </Link>
      ) : null
    case 'campaign':
      return allowed('campaigns') ? (
        <Link to="/campaigns/$campaignId" params={{ campaignId: id }} className={LINK_CLASS}>
          Open campaign
        </Link>
      ) : null
    case 'application':
      return (
        <Link to="/applications" search={{ q: id }} className={LINK_CLASS}>
          Open in Applications
        </Link>
      )
    case 'template':
      return allowed('templates') ? (
        <Link to="/templates" search={{ id }} className={LINK_CLASS}>
          Open template
        </Link>
      ) : null
    case 'suppression':
      return allowed('suppressions') ? (
        <Link to="/settings/suppressions" search={{ q: id }} className={LINK_CLASS}>
          Suppressions
        </Link>
      ) : null
    case 'identity':
      return allowed('mail') ? (
        <Link to="/settings/identities" search={{ id }} className={LINK_CLASS}>
          Open identity
        </Link>
      ) : null
    default:
      return null
  }
}

function ActorAvatar({ item }: { item: TActivity }) {
  if (item.actor_type !== 'user') {
    const Icon = item.actor_type === 'webhook' ? WebhookIcon : BotIcon
    return (
      <Avatar className="size-5">
        <AvatarFallback className="text-[10px]">
          <Icon className="size-3" />
        </AvatarFallback>
      </Avatar>
    )
  }
  return (
    <Avatar className="size-5">
      <AvatarFallback className="text-[10px]">{initialsOf(actorName(item))}</AvatarFallback>
    </Avatar>
  )
}

export function ActivityItem({ item }: { item: TActivity }) {
  const Icon = CATEGORY_ICONS[item.category] ?? HistoryIcon
  return (
    <Item size="sm" className="items-start px-0">
      <ItemMedia variant="icon" className="bg-muted text-muted-foreground size-8 rounded-md">
        <Icon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none font-normal break-words whitespace-normal">
          {item.summary}
        </ItemTitle>
        <ItemDescription className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
          <span className="inline-flex items-center gap-1.5">
            <ActorAvatar item={item} />
            {actorName(item)}
          </span>
          <span aria-hidden>·</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <time dateTime={item.at} className="tabular-nums">
                {formatTime(item.at)}
              </time>
            </TooltipTrigger>
            <TooltipContent>
              {formatDateTime(item.at)} ({formatUtcDateTime(item.at)})
            </TooltipContent>
          </Tooltip>
          <SubjectLink item={item} />
        </ItemDescription>
      </ItemContent>
    </Item>
  )
}
