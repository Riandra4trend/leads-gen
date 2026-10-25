import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { CampaignsPage } from '@/components/features/campaigns/campaigns-page'
import {
  campaignsSearchSchema,
  type TCampaignsSearch,
} from '@/components/features/campaigns/campaigns-search'

export const Route = createFileRoute('/campaigns/')({
  validateSearch: campaignsSearchSchema,
  component: CampaignsRoute,
})

function CampaignsRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TCampaignsSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return <CampaignsPage search={search} onSearchChange={onSearchChange} />
}
