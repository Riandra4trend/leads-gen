import {
  CalendarClockIcon,
  ClipboardListIcon,
  FileTextIcon,
  HistoryIcon,
  InboxIcon,
  LayoutTemplateIcon,
  MegaphoneIcon,
  RadarIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  type LucideIcon,
} from 'lucide-react'
import { hasCapability } from '@/apis/settings/hooks'
import type { TCapability, TSettings } from '@/apis/settings/types'

export type TNavBadge = 'inbox_unread' | 'drafts' | 'scheduled' | 'failed' | 'hunt'

export type TNavItem = {
  to:
    | '/mail/inbox'
    | '/mail/drafts'
    | '/mail/scheduled'
    | '/mail/sent'
    | '/campaigns'
    | '/templates'
    | '/explore'
    | '/hunt'
    | '/applications'
    | '/activity'
    | '/settings'
  label: string
  icon: LucideIcon
  capability?: TCapability
  badge?: TNavBadge
}

export type TNavGroup = { label: string; items: TNavItem[] }

export const NAV_GROUPS: TNavGroup[] = [
  {
    label: 'Mail',
    items: [
      {
        to: '/mail/inbox',
        label: 'Inbox',
        icon: InboxIcon,
        capability: 'inbox',
        badge: 'inbox_unread',
      },
      {
        to: '/mail/drafts',
        label: 'Drafts',
        icon: FileTextIcon,
        capability: 'mail',
        badge: 'drafts',
      },
      {
        to: '/mail/scheduled',
        label: 'Scheduled',
        icon: CalendarClockIcon,
        capability: 'mail',
        badge: 'scheduled',
      },
      { to: '/mail/sent', label: 'Sent', icon: SendIcon, capability: 'mail', badge: 'failed' },
    ],
  },
  {
    label: 'Campaigns',
    items: [
      { to: '/campaigns', label: 'Campaigns', icon: MegaphoneIcon, capability: 'campaigns' },
      { to: '/templates', label: 'Templates', icon: LayoutTemplateIcon, capability: 'templates' },
    ],
  },
  {
    label: 'Outreach',
    items: [
      { to: '/explore', label: 'Explore', icon: SearchIcon },
      { to: '/hunt', label: 'Auto hunt', icon: RadarIcon, badge: 'hunt' },
      { to: '/applications', label: 'Applications', icon: ClipboardListIcon },
    ],
  },
  {
    label: 'Workspace',
    items: [
      { to: '/activity', label: 'Activity', icon: HistoryIcon, capability: 'activity' },
      { to: '/settings', label: 'Settings', icon: SettingsIcon, capability: 'auth' },
    ],
  },
]

export const PAGE_TITLES: Record<string, string[]> = {
  '/explore': ['Explore'],
  '/hunt': ['Auto hunt'],
  '/applications': ['Applications'],
  '/mail/inbox': ['Mail', 'Inbox'],
  '/mail/drafts': ['Mail', 'Drafts'],
  '/mail/scheduled': ['Mail', 'Scheduled'],
  '/mail/sent': ['Mail', 'Sent'],
  '/campaigns': ['Campaigns'],
  '/templates': ['Templates'],
  '/activity': ['Activity'],
  '/settings': ['Settings'],
  '/settings/profile': ['Settings', 'Profile'],
  '/settings/identities': ['Settings', 'Identities'],
  '/settings/suppressions': ['Settings', 'Suppressions'],
  '/settings/sending': ['Settings', 'Sending'],
  '/settings/account': ['Settings', 'Account'],
}

const APP_NAME = 'Leads Gen'
const CAMPAIGN_PATH = /^\/campaigns\/([^/]+)\/?$/

export function campaignIdOf(pathname: string): string | null {
  const match = CAMPAIGN_PATH.exec(pathname)
  if (!match) {
    return null
  }
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function visibleNavGroups(settings: TSettings | undefined): TNavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) => !item.capability || hasCapability(settings, item.capability),
    ),
  })).filter((group) => group.items.length > 0)
}

export function pageTitlesFor(pathname: string, campaignName?: string): string[] {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (PAGE_TITLES[path]) {
    return PAGE_TITLES[path]
  }
  return path.startsWith('/campaigns/') ? ['Campaigns', campaignName || 'Campaign'] : [APP_NAME]
}

export function documentTitleFor(titles: string[], unread: number): string {
  const page = titles[titles.length - 1] ?? APP_NAME
  const base = page === APP_NAME ? APP_NAME : `${page} · ${APP_NAME}`
  return unread > 0 ? `(${unread}) ${base}` : base
}
