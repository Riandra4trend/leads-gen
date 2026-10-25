import type { ReactNode } from 'react'
import type { TCampaign } from '@/apis/campaigns'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { cn } from '@/lib/utils'
import { CAMPAIGN_ACTION_COPY } from './campaign-actions'
import { campaignActions, type TCampaignAction } from './campaign-builder'
import { CampaignStatusBadge } from './campaign-status-badge'

type TCampaignHeaderProps = {
  campaign: TCampaign
  description: string
  pending: boolean
  onAction: (action: TCampaignAction, campaign: TCampaign) => void
  launch?: ReactNode
}

export function CampaignHeader({
  campaign,
  description,
  pending,
  onAction,
  launch,
}: TCampaignHeaderProps) {
  return (
    <PageHeader
      className={cn(PAGE_GUTTER, 'mt-6')}
      title={campaign.name}
      description={description}
      actions={
        <ButtonGroup className="flex-wrap items-center gap-2">
          <CampaignStatusBadge status={campaign.status} />
          {launch}
          {campaignActions(campaign.status).map((action) => {
            const { label, icon: Icon, destructive } = CAMPAIGN_ACTION_COPY[action]
            return (
              <Button
                key={action}
                size="sm"
                variant={action === 'resume' ? 'default' : 'outline'}
                className={cn(destructive && 'text-destructive hover:text-destructive')}
                disabled={pending}
                onClick={() => onAction(action, campaign)}
              >
                <Icon />
                {label}
              </Button>
            )
          })}
        </ButtonGroup>
      }
    />
  )
}
