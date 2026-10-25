import { HistoryIcon, SearchXIcon } from 'lucide-react'
import { useMemo } from 'react'
import { flattenActivity, useActivityFeed, type TActivityParams } from '@/apis/activity'
import { useSettings } from '@/apis/settings'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/card'
import { Field, FieldGroup } from '@/components/ui/field'
import { ItemGroup } from '@/components/ui/item'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { activityPeople, groupByDay } from './activity-feed'
import { ActivityItem } from './activity-item'
import { ACTIVITY_CATEGORIES, type TActivitySearch } from './activity-search'

const PAGE_SIZE = 50
const EVERYTHING = 'all'
const EVERYONE = 'everyone'

const CATEGORY_LABELS: Record<(typeof ACTIVITY_CATEGORIES)[number], string> = {
  auth: 'Sign-ins and accounts',
  mail: 'Mail',
  inbox: 'Inbox',
  campaign: 'Campaigns',
  outreach: 'Outreach',
  settings: 'Settings',
}

type TActivityPageProps = {
  search: TActivitySearch
  onSearchChange: (patch: Partial<TActivitySearch>) => void
}

export function ActivityPage({ search, onSearchChange }: TActivityPageProps) {
  const { data: settings } = useSettings()
  const params = useMemo<TActivityParams>(
    () => ({
      category: search.category,
      actor_user_id: search.actor_user_id,
      per_page: PAGE_SIZE,
    }),
    [search.category, search.actor_user_id],
  )
  const feed = useActivityFeed(params)
  const items = useMemo(() => flattenActivity(feed.data?.pages ?? []), [feed.data])
  const days = useMemo(() => groupByDay(items), [items])
  const people = useMemo(
    () => activityPeople(items, settings?.user, search.actor_user_id),
    [items, settings?.user, search.actor_user_id],
  )
  const filtered = Boolean(search.category || search.actor_user_id)

  return (
    <>
      <PageHeader
        className={cn(PAGE_GUTTER, 'mt-6')}
        title="Activity"
        description="Who sent what, sign-ins, replies and setting changes, newest first."
      />
      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <CardHeader className="border-b py-4">
          <Field orientation="horizontal" className="flex-wrap gap-3">
            <Select
              value={search.category ?? EVERYTHING}
              onValueChange={(value) =>
                onSearchChange({ category: ACTIVITY_CATEGORIES.find((item) => item === value) })
              }
            >
              <SelectTrigger className="w-full sm:w-56" aria-label="Filter by kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERYTHING}>All activity</SelectItem>
                {ACTIVITY_CATEGORIES.map((category) => (
                  <SelectItem key={category} value={category}>
                    {CATEGORY_LABELS[category]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={search.actor_user_id ?? EVERYONE}
              onValueChange={(value) =>
                onSearchChange({ actor_user_id: value === EVERYONE ? undefined : value })
              }
            >
              <SelectTrigger className="w-full sm:w-56" aria-label="Filter by person">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={EVERYONE}>Everyone</SelectItem>
                {people.map((person) => (
                  <SelectItem key={person.id} value={person.id}>
                    {person.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </CardHeader>
        <CardContent className="py-4">
          {feed.isPending ? (
            <FieldGroup className="gap-3">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-12 w-full" />
              ))}
            </FieldGroup>
          ) : feed.isError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not load the activity</AlertTitle>
              <AlertDescription>{errorMessage(feed.error)}</AlertDescription>
            </Alert>
          ) : days.length === 0 ? (
            <EmptyState
              icon={filtered ? SearchXIcon : HistoryIcon}
              title={filtered ? 'Nothing matches these filters' : 'No activity yet'}
              description={
                filtered
                  ? 'Pick another kind or person.'
                  : 'Sign-ins, sends, replies and setting changes appear here.'
              }
            />
          ) : (
            <div className="flex flex-col gap-6">
              {days.map((day) => (
                <section key={day.key} aria-label={day.heading}>
                  <h3 className="text-muted-foreground mb-1 text-xs font-medium tracking-wide uppercase">
                    {day.heading}
                  </h3>
                  <ItemGroup className="gap-0">
                    {day.items.map((item) => (
                      <ActivityItem key={item.id} item={item} />
                    ))}
                  </ItemGroup>
                </section>
              ))}
            </div>
          )}
        </CardContent>
        {feed.hasNextPage && (
          <CardFooter className="justify-center border-t">
            <Button
              variant="outline"
              disabled={feed.isFetchingNextPage}
              onClick={() => void feed.fetchNextPage()}
            >
              {feed.isFetchingNextPage && <Spinner />}
              Load more
            </Button>
          </CardFooter>
        )}
      </Card>
    </>
  )
}
