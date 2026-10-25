import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { sentSearchSchema, type TSentSearch } from '@/components/features/mail/messages/mail-search'
import { MessageListPage } from '@/components/features/mail/messages/message-list-page'

export const Route = createFileRoute('/mail/sent')({
  validateSearch: sentSearchSchema,
  component: SentRoute,
})

function SentRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TSentSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return (
    <MessageListPage box={search.tab ?? 'sent'} search={search} onSearchChange={onSearchChange} />
  )
}
