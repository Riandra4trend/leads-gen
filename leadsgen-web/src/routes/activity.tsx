import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { ActivityPage } from '@/components/features/activity/activity-page'
import {
  activitySearchSchema,
  type TActivitySearch,
} from '@/components/features/activity/activity-search'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/activity')({
  validateSearch: activitySearchSchema,
  beforeLoad: requireCapability('activity'),
  component: ActivityRoute,
})

function ActivityRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TActivitySearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return <ActivityPage search={search} onSearchChange={onSearchChange} />
}
