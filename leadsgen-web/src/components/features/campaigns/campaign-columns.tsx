import type { TCampaignCounts, TCampaignSummary } from '@/apis/campaigns'
import { DataTableColumnHeader } from '@/components/features/shared/data-table/data-table-column-header'
import type { TColumnDef } from '@/components/features/shared/data-table/features'
import { TimeCell } from '@/components/features/shared/time-cell'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Progress } from '@/components/ui/progress'
import { CampaignActionsMenu } from './campaign-actions'
import { campaignProgress, type TCampaignAction } from './campaign-builder'
import { CampaignStatusBadge } from './campaign-status-badge'

function ProgressCell({ counts }: { counts: TCampaignCounts }) {
  const { percent } = campaignProgress(counts)
  return (
    <div className="flex w-32 flex-col gap-1.5">
      <ItemDescription className="text-xs tabular-nums">
        {counts.sent}/{counts.total} sent
        {counts.failed > 0 && (
          <span className="text-destructive">{` · ${counts.failed} failed`}</span>
        )}
      </ItemDescription>
      <Progress value={percent} aria-label={`${percent}% processed`} />
    </div>
  )
}

export function campaignColumns(
  onOpen: (campaign: TCampaignSummary) => void,
  onAction: (action: TCampaignAction, campaign: TCampaignSummary) => void,
): TColumnDef<TCampaignSummary>[] {
  return [
    {
      id: 'name',
      accessorKey: 'name',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Campaign" />,
      cell: ({ row }) => (
        <Item size="xs" className="min-w-48 p-0">
          <ItemContent className="min-w-0">
            <ItemTitle className="max-w-xs truncate">{row.original.name}</ItemTitle>
            <ItemDescription className="max-w-xs truncate font-mono text-xs">
              {row.original.from_address || 'No sender yet'}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'status',
      enableSorting: false,
      header: 'Status',
      cell: ({ row }) => <CampaignStatusBadge status={row.original.status} />,
    },
    {
      id: 'progress',
      enableSorting: false,
      header: 'Progress',
      cell: ({ row }) => <ProgressCell counts={row.original.counts} />,
    },
    {
      id: 'start',
      enableSorting: false,
      header: 'Start',
      cell: ({ row }) => <TimeCell iso={row.original.launched_at ?? row.original.start_at} />,
    },
    {
      id: 'updated_at',
      accessorKey: 'updated_at',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Updated" />,
      cell: ({ row }) => <TimeCell iso={row.original.updated_at} />,
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <ItemDescription className="sr-only">Actions</ItemDescription>,
      cell: ({ row }) => (
        <CampaignActionsMenu campaign={row.original} onOpen={onOpen} onAction={onAction} />
      ),
    },
  ]
}
