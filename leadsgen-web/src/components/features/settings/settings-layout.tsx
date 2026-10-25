import { Link, Outlet, useRouterState } from '@tanstack/react-router'
import { useEffect, useRef } from 'react'
import { hasCapability, useSettings, type TCapability } from '@/apis/settings'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

type TSettingsTab = {
  to:
    | '/settings/profile'
    | '/settings/identities'
    | '/settings/suppressions'
    | '/settings/sending'
    | '/settings/account'
  label: string
  capability: TCapability
}

const SETTINGS_TABS: TSettingsTab[] = [
  { to: '/settings/profile', label: 'Profile', capability: 'profile' },
  { to: '/settings/identities', label: 'Identities', capability: 'mail' },
  { to: '/settings/suppressions', label: 'Suppressions', capability: 'suppressions' },
  { to: '/settings/sending', label: 'Sending', capability: 'mail' },
  { to: '/settings/account', label: 'Account', capability: 'auth' },
]

export function SettingsLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { data: settings } = useSettings()
  const listRef = useRef<HTMLDivElement>(null)
  const tabs = SETTINGS_TABS.filter((tab) => hasCapability(settings, tab.capability))
  const current = tabs.find((tab) => pathname.startsWith(tab.to))?.to ?? ''

  useEffect(() => {
    listRef.current
      ?.querySelector('[data-state="active"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [current])

  return (
    <>
      <PageHeader
        className={cn(PAGE_GUTTER, 'mt-6')}
        title="Settings"
        description="Your outreach profile, sender identities, suppressions, sending limits and account."
      />
      <Tabs value={current} className={PAGE_GUTTER}>
        <TabsList
          ref={listRef}
          variant="line"
          className="max-w-full [scrollbar-width:none] justify-start overflow-x-auto overflow-y-hidden pb-1.5 group-data-horizontal/tabs:h-9"
        >
          {tabs.map((tab) => (
            <TabsTrigger key={tab.to} value={tab.to} asChild>
              <Link to={tab.to}>{tab.label}</Link>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <Outlet />
    </>
  )
}
