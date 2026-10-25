import { useNavigate } from '@tanstack/react-router'
import { MegaphoneIcon, PlusIcon, SearchXIcon } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import {
  useCampaigns,
  type TCampaignParams,
  type TCampaignSort,
  type TCampaignSummary,
} from '@/apis/campaigns'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { DataTable } from '@/components/features/shared/data-table/data-table'
import { fromSortingState, toSortingState } from '@/components/features/shared/data-table/sorting'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { useCampaignActions } from './campaign-actions'
import { campaignColumns } from './campaign-columns'
import type { TCampaignsSearch } from './campaigns-search'
import { CampaignsToolbar } from './campaigns-toolbar'
import { NewCampaignDialog } from './new-campaign-dialog'

const NO_CAMPAIGNS: TCampaignSummary[] = []

type TCampaignsPageProps = {
  search: TCampaignsSearch
  onSearchChange: (patch: Partial<TCampaignsSearch>) => void
}

export function CampaignsPage({ search, onSearchChange }: TCampaignsPageProps) {
  const navigate = useNavigate()
  const params = useMemo<TCampaignParams>(
    () => ({
      status: search.status,
      q: search.q || undefined,
      sort: search.sort,
      order: search.order,
      page: search.page ?? 1,
      per_page: search.per_page ?? 20,
    }),
    [search.status, search.q, search.sort, search.order, search.page, search.per_page],
  )
  const campaigns = useCampaigns(params)
  const actions = useCampaignActions()
  const { execute } = actions
  const [creating, setCreating] = useState(false)
  const openCampaign = useCallback(
    (campaign: { id: string }) =>
      void navigate({ to: '/campaigns/$campaignId', params: { campaignId: campaign.id } }),
    [navigate],
  )
  const columns = useMemo(() => campaignColumns(openCampaign, execute), [openCampaign, execute])
  const sorting = useMemo(
    () => toSortingState(search.sort, search.order),
    [search.sort, search.order],
  )
  const setQuery = useCallback(
    (q: string) => onSearchChange({ q: q || undefined, page: undefined }),
    [onSearchChange],
  )
  const filtered = Boolean(search.status || search.q)

  return (
    <>
      <PageHeader
        className={cn(PAGE_GUTTER, 'mt-6')}
        title="Campaigns"
        description="Send one message to many recipients, a few per minute, within the daily cap."
        actions={
          <Button onClick={() => setCreating(true)}>
            <PlusIcon />
            New campaign
          </Button>
        }
      />
      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <CampaignsToolbar
          search={search.q ?? ''}
          onSearchChange={setQuery}
          status={search.status}
          onStatusChange={(status) => onSearchChange({ status, page: undefined })}
        />
        {campaigns.isError ? (
          <CardContent className="py-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load campaigns</AlertTitle>
              <AlertDescription>{errorMessage(campaigns.error)}</AlertDescription>
            </Alert>
          </CardContent>
        ) : (
          <DataTable
            columns={columns}
            data={campaigns.data?.data ?? NO_CAMPAIGNS}
            pagination={campaigns.data?.pagination}
            sorting={sorting}
            onSortingChange={(next) =>
              onSearchChange({ ...fromSortingState<TCampaignSort>(next), page: undefined })
            }
            onPageChange={(page) => onSearchChange({ page })}
            onPageSizeChange={(perPage) => onSearchChange({ per_page: perPage, page: undefined })}
            getRowId={(campaign) => campaign.id}
            loading={campaigns.isPending}
            fetching={campaigns.isPlaceholderData}
            onRowClick={openCampaign}
            empty={
              <EmptyState
                icon={filtered ? SearchXIcon : MegaphoneIcon}
                title={filtered ? 'Nothing matches these filters' : 'No campaigns yet'}
                description={
                  filtered
                    ? 'Clear the search or pick another status.'
                    : 'Write one message, import a CSV of recipients and send at a steady pace.'
                }
                action={
                  filtered ? undefined : (
                    <Button onClick={() => setCreating(true)}>
                      <PlusIcon />
                      New campaign
                    </Button>
                  )
                }
              />
            }
          />
        )}
      </Card>
      <NewCampaignDialog open={creating} onOpenChange={setCreating} onCreated={openCampaign} />
      <ConfirmDialog {...actions.confirmProps} />
    </>
  )
}
