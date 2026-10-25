import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { IdentitiesPage } from '@/components/features/settings/identities-page'
import {
  identitiesSearchSchema,
  type TIdentitiesSearch,
} from '@/components/features/settings/settings-search'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/settings/identities')({
  validateSearch: identitiesSearchSchema,
  beforeLoad: requireCapability('mail'),
  component: IdentitiesRoute,
})

function IdentitiesRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TIdentitiesSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return <IdentitiesPage search={search} onSearchChange={onSearchChange} />
}
