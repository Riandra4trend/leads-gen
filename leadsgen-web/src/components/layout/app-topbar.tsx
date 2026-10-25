import { useRouterState } from '@tanstack/react-router'
import { Fragment } from 'react'
import { useCampaign } from '@/apis/campaigns'
import { useHuntRun } from '@/apis/hunt'
import { useMailCounts } from '@/apis/messages'
import { hasCapability, useSettings } from '@/apis/settings'
import { Badge } from '@/components/ui/badge'
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Item, ItemActions, ItemContent, ItemMedia } from '@/components/ui/item'
import { Separator } from '@/components/ui/separator'
import { SidebarTrigger } from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { cn } from '@/lib/utils'
import { campaignIdOf, documentTitleFor, pageTitlesFor } from './nav-config'
import { QuotaBadge } from './quota-badge'
import { ThemeToggle } from './theme-toggle'

export function AppTopbar() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { data: run } = useHuntRun()
  const { data: settings } = useSettings()
  const { data: counts } = useMailCounts()
  const { data: campaign } = useCampaign(campaignIdOf(pathname))
  const titles = pageTitlesFor(pathname, campaign?.name)
  const nested = titles.length > 1
  const signedIn = hasCapability(settings, 'auth')

  useDocumentTitle(signedIn ? documentTitleFor(titles, counts?.inbox_unread ?? 0) : null)

  return (
    <Item className="bg-background/80 sticky top-0 z-30 rounded-none border-b px-4 backdrop-blur">
      <ItemMedia>
        <SidebarTrigger />
        <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <Breadcrumb>
          <BreadcrumbList className="flex-nowrap">
            <BreadcrumbItem className={cn('shrink-0', nested && 'hidden sm:inline-flex')}>
              Leads Gen
            </BreadcrumbItem>
            {titles.map((title, index) => {
              const last = index === titles.length - 1
              return (
                <Fragment key={`${index}:${title}`}>
                  <BreadcrumbSeparator className={cn(index === 0 && nested && 'hidden sm:block')} />
                  <BreadcrumbItem className={last ? 'min-w-0' : 'shrink-0'}>
                    {last ? <BreadcrumbPage className="truncate">{title}</BreadcrumbPage> : title}
                  </BreadcrumbItem>
                </Fragment>
              )
            })}
          </BreadcrumbList>
        </Breadcrumb>
      </ItemContent>
      <ItemActions>
        {settings?.quota && <QuotaBadge quota={settings.quota} className="hidden sm:inline-flex" />}
        {run?.running && (
          <Badge variant="outline" className="border-primary/30 bg-primary/10 text-primary">
            <Spinner />
            Hunting
          </Badge>
        )}
        <ThemeToggle />
      </ItemActions>
    </Item>
  )
}
