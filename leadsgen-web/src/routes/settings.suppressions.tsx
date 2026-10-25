import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import {
  suppressionsSearchSchema,
  type TSuppressionsSearch,
} from '@/components/features/settings/settings-search'
import { SuppressionsPage } from '@/components/features/settings/suppressions-page'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/settings/suppressions')({
  validateSearch: suppressionsSearchSchema,
  beforeLoad: requireCapability('suppressions'),
  component: SuppressionsRoute,
})

function SuppressionsRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TSuppressionsSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return <SuppressionsPage search={search} onSearchChange={onSearchChange} />
}
