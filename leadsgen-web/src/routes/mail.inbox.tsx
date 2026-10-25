import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { InboxPage } from '@/components/features/mail/inbox/inbox-page'
import { inboxSearchSchema, type TInboxSearch } from '@/components/features/mail/inbox/inbox-search'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/mail/inbox')({
  validateSearch: inboxSearchSchema,
  beforeLoad: requireCapability('inbox'),
  component: InboxRoute,
})

function InboxRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TInboxSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return <InboxPage search={search} onSearchChange={onSearchChange} />
}
