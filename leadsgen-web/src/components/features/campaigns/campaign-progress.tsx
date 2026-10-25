import {
  CircleAlertIcon,
  CircleSlashIcon,
  HourglassIcon,
  MailXIcon,
  SendIcon,
  ShieldBanIcon,
  TriangleAlertIcon,
  UsersIcon,
} from 'lucide-react'
import { isLiveCampaign, type TCampaign, type TCampaignRecipient } from '@/apis/campaigns'
import { useSettings } from '@/apis/settings'
import { MessageSheet } from '@/components/features/mail/messages/message-sheet'
import { StatGrid } from '@/components/features/shared/stat-grid'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'
import { formatDateTime, formatUtcDateTime } from '@/libs/datetime'
import {
  AUTO_PAUSE_COPY,
  campaignProgress,
  campaignStatusLine,
  estimateText,
  hourlyLabel,
  throttleLabel,
} from './campaign-builder'
import { CampaignRecipientsTable } from './campaign-recipients-table'
import { CampaignStatusBadge } from './campaign-status-badge'
import type { TCampaignSearch } from './campaigns-search'

function senderLabel(campaign: TCampaign): string {
  return campaign.from_name
    ? `${campaign.from_name} <${campaign.from_address}>`
    : campaign.from_address
}

function DetailRow({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words" title={title}>
        {value}
      </dd>
    </>
  )
}

type TCampaignProgressProps = {
  campaign: TCampaign
  search: TCampaignSearch
  onSearchChange: (patch: Partial<TCampaignSearch>) => void
}

export function CampaignProgress({ campaign, search, onSearchChange }: TCampaignProgressProps) {
  const { data: settings } = useSettings()
  const { processed, total, percent } = campaignProgress(campaign.counts)
  const { counts } = campaign
  const autoPause =
    campaign.status === 'paused' &&
    (campaign.paused_reason === 'complaint' || campaign.paused_reason === 'bounce_rate')
      ? AUTO_PAUSE_COPY[campaign.paused_reason]
      : null
  const started = campaign.launched_at ?? campaign.start_at

  const openRecipient = (recipient: TCampaignRecipient) => {
    if (recipient.message_id) {
      onSearchChange({ row: recipient.message_id })
    }
  }

  return (
    <>
      {autoPause && (
        <Alert className={cn(PAGE_GUTTER, 'w-auto')}>
          <TriangleAlertIcon />
          <AlertTitle>{autoPause.title}</AlertTitle>
          <AlertDescription>{autoPause.description}</AlertDescription>
        </Alert>
      )}
      {campaign.last_error && (
        <Alert variant="destructive" className={cn(PAGE_GUTTER, 'w-auto')}>
          <CircleAlertIcon />
          <AlertTitle>Last problem</AlertTitle>
          <AlertDescription>{campaign.last_error}</AlertDescription>
        </Alert>
      )}
      <StatGrid
        className={PAGE_GUTTER}
        stats={[
          { label: 'Total', value: counts.total, icon: UsersIcon },
          { label: 'Sent', value: counts.sent, icon: SendIcon },
          { label: 'Pending', value: counts.pending + counts.queued, icon: HourglassIcon },
          { label: 'Failed', value: counts.failed, icon: CircleAlertIcon },
          { label: 'Skipped', value: counts.skipped, icon: CircleSlashIcon },
          { label: 'Bounced', value: counts.bounced, icon: MailXIcon },
          { label: 'Complained', value: counts.complained, icon: ShieldBanIcon },
        ]}
      />
      <Card className={PAGE_GUTTER}>
        <CardHeader>
          <CardTitle>Progress</CardTitle>
          <CardDescription>{campaignStatusLine(campaign, settings?.quota)}</CardDescription>
          <CardAction>
            <CampaignStatusBadge status={campaign.status} />
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="campaign-progress" className="tabular-nums">
              {processed} of {total} processed
            </FieldLabel>
            <Progress id="campaign-progress" value={percent} />
            {campaign.estimate.remaining > 0 && campaign.status !== 'canceled' && (
              <FieldDescription>{estimateText(campaign.estimate)}</FieldDescription>
            )}
          </Field>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <DetailRow label="From" value={senderLabel(campaign)} />
            <DetailRow label="Subject" value={campaign.subject_template} />
            <DetailRow
              label="Pace"
              value={`${throttleLabel(campaign.throttle_per_minute)}, ${hourlyLabel(campaign.throttle_per_minute)}`}
            />
            {started && (
              <DetailRow
                label={campaign.status === 'scheduled' ? 'Starts' : 'Started'}
                value={formatDateTime(started)}
                title={formatUtcDateTime(started)}
              />
            )}
            {campaign.completed_at && (
              <DetailRow
                label="Completed"
                value={formatDateTime(campaign.completed_at)}
                title={formatUtcDateTime(campaign.completed_at)}
              />
            )}
          </dl>
        </CardContent>
      </Card>
      <CampaignRecipientsTable
        campaign={campaign}
        search={search}
        onSearchChange={onSearchChange}
        live={isLiveCampaign(campaign.status)}
        statusTabs
        onRowClick={openRecipient}
      />
      <MessageSheet id={search.row ?? null} onClose={() => onSearchChange({ row: undefined })} />
    </>
  )
}
