import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import {
  scheduledSearchSchema,
  type TMessageListSearch,
} from '@/components/features/mail/messages/mail-search'
import { MessageListPage } from '@/components/features/mail/messages/message-list-page'

export const Route = createFileRoute('/mail/scheduled')({
  validateSearch: scheduledSearchSchema,
  component: ScheduledRoute,
})

function ScheduledRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TMessageListSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return <MessageListPage box="scheduled" search={search} onSearchChange={onSearchChange} />
}
