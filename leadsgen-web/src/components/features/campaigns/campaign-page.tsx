import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeftIcon, SearchXIcon } from 'lucide-react'
import { useCampaign } from '@/apis/campaigns'
import { useSettings } from '@/apis/settings'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { useCampaignActions } from './campaign-actions'
import { campaignStatusLine } from './campaign-builder'
import { CampaignDraft } from './campaign-draft'
import { CampaignHeader } from './campaign-header'
import { CampaignProgress } from './campaign-progress'
import type { TCampaignSearch } from './campaigns-search'

function CampaignLoading() {
  return (
    <>
      <div className={cn(PAGE_GUTTER, 'mt-6 flex flex-col gap-2')}>
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-5 w-80 max-w-full" />
      </div>
      <Skeleton className={cn(PAGE_GUTTER, 'h-9 w-80 max-w-full')} />
      <Skeleton className={cn(PAGE_GUTTER, 'mb-6 h-96')} />
    </>
  )
}

type TCampaignPageProps = {
  campaignId: string
  search: TCampaignSearch
  onSearchChange: (patch: Partial<TCampaignSearch>) => void
}

export function CampaignPage({ campaignId, search, onSearchChange }: TCampaignPageProps) {
  const navigate = useNavigate()
  const campaign = useCampaign(campaignId)
  const { data: settings } = useSettings()
  const actions = useCampaignActions({
    onDeleted: () => void navigate({ to: '/campaigns', ignoreBlocker: true }),
  })

  if (campaign.isPending) {
    return <CampaignLoading />
  }

  if (campaign.isError) {
    return (
      <>
        <PageHeader
          className={cn(PAGE_GUTTER, 'mt-6')}
          title="Campaign"
          description="This campaign could not be opened."
        />
        <Card className={cn(PAGE_GUTTER, 'mb-6 py-0')}>
          <EmptyState
            icon={SearchXIcon}
            title="Campaign not found"
            description={errorMessage(campaign.error)}
            action={
              <Button variant="outline" asChild>
                <Link to="/campaigns">
                  <ArrowLeftIcon />
                  Back to campaigns
                </Link>
              </Button>
            }
          />
        </Card>
      </>
    )
  }

  const data = campaign.data
  const header = {
    description: campaignStatusLine(data, settings?.quota),
    pending: actions.pending,
    onAction: actions.execute,
  }

  return (
    <>
      {data.status === 'draft' ? (
        <CampaignDraft
          campaign={data}
          search={search}
          onSearchChange={onSearchChange}
          header={header}
        />
      ) : (
        <>
          <CampaignHeader campaign={data} {...header} />
          <CampaignProgress campaign={data} search={search} onSearchChange={onSearchChange} />
        </>
      )}
      <ConfirmDialog {...actions.confirmProps} />
    </>
  )
}
