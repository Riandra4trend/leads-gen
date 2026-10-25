import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { CampaignPage } from '@/components/features/campaigns/campaign-page'
import {
  campaignSearchSchema,
  type TCampaignSearch,
} from '@/components/features/campaigns/campaigns-search'

export const Route = createFileRoute('/campaigns/$campaignId')({
  validateSearch: campaignSearchSchema,
  component: CampaignRoute,
})

function CampaignRoute() {
  const { campaignId } = Route.useParams()
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TCampaignSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return (
    <CampaignPage
      key={campaignId}
      campaignId={campaignId}
      search={search}
      onSearchChange={onSearchChange}
    />
  )
}
