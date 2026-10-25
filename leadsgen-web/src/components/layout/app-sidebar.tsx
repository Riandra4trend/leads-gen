import { Link, useRouterState } from '@tanstack/react-router'
import { useHuntRun } from '@/apis/hunt'
import { useMailCounts, type TMailCounts } from '@/apis/messages'
import { hasCapability, useSettings } from '@/apis/settings'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { ComposeButton } from './compose-button'
import { visibleNavGroups, type TNavBadge } from './nav-config'
import { NavUser } from './nav-user'
import { StatusIndicators } from './status-indicators'

type TNavBadgeProps = {
  badge: TNavBadge
  counts: TMailCounts | undefined
  hunting: boolean
}

function NavBadge({ badge, counts, hunting }: TNavBadgeProps) {
  if (badge === 'hunt') {
    return hunting ? (
      <SidebarMenuBadge aria-label="Hunt running">
        <Spinner />
      </SidebarMenuBadge>
    ) : null
  }
  const value = counts?.[badge] ?? 0
  if (value <= 0) {
    return null
  }
  if (badge === 'failed') {
    return (
      <SidebarMenuBadge className="text-destructive gap-1" aria-label={`${value} failed`}>
        {value}
        <span className="bg-destructive size-1.5 rounded-full" />
      </SidebarMenuBadge>
    )
  }
  return <SidebarMenuBadge>{value}</SidebarMenuBadge>
}

export function AppSidebar() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { data: settings } = useSettings()
  const { data: counts } = useMailCounts()
  const { data: run } = useHuntRun()
  const signedIn = hasCapability(settings, 'auth')
  const mail = hasCapability(settings, 'mail')
  const hunting = hasCapability(settings, 'hunt_control') && Boolean(run?.running)
  const home = hasCapability(settings, 'inbox') ? '/mail/inbox' : '/explore'
  const subtitle = signedIn ? (settings?.user?.email ?? settings?.sender) : settings?.sender

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton size="lg" asChild>
              <Link to={home}>
                <Avatar className="rounded-md">
                  <AvatarImage src="/favicon.svg" alt="Leads Gen" />
                  <AvatarFallback>LG</AvatarFallback>
                </Avatar>
                <Item size="xs" className="p-0">
                  <ItemContent className="gap-0">
                    <ItemTitle>Leads Gen</ItemTitle>
                    <ItemDescription className="truncate text-xs">
                      {subtitle ?? 'Loading sender'}
                    </ItemDescription>
                  </ItemContent>
                </Item>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
        {mail && <ComposeButton />}
      </SidebarHeader>
      <SidebarContent>
        {visibleNavGroups(settings).map((group) => (
          <SidebarGroup key={group.label}>
            <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {group.items.map(({ to, label, icon: Icon, badge }) => (
                  <SidebarMenuItem key={to}>
                    <SidebarMenuButton asChild isActive={pathname.startsWith(to)} tooltip={label}>
                      <Link to={to}>
                        <Icon />
                        {label}
                      </Link>
                    </SidebarMenuButton>
                    {badge && <NavBadge badge={badge} counts={counts} hunting={hunting} />}
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      {signedIn ? (
        <SidebarFooter>
          <Item variant="outline" size="sm" className="group-data-[collapsible=icon]:hidden">
            <ItemContent>
              <StatusIndicators />
            </ItemContent>
          </Item>
          <NavUser />
        </SidebarFooter>
      ) : (
        <SidebarFooter className="group-data-[collapsible=icon]:hidden">
          <Item variant="outline" size="sm">
            <ItemMedia variant="icon">
              <StatusIndicators />
            </ItemMedia>
          </Item>
        </SidebarFooter>
      )}
      <SidebarRail />
    </Sidebar>
  )
}
