import type { SortingState } from '@tanstack/react-table'
import { SearchIcon, SearchXIcon, UsersIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  useCampaignRecipients,
  type TCampaign,
  type TCampaignRecipient,
  type TRecipientParams,
  type TRecipientStatus,
} from '@/apis/campaigns'
import { DataTable } from '@/components/features/shared/data-table/data-table'
import type { TColumnDef } from '@/components/features/shared/data-table/features'
import { EmptyState } from '@/components/features/shared/empty-state'
import { TimeCell } from '@/components/features/shared/time-cell'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { RECIPIENT_STATUS_LABELS, RecipientStatusBadge } from './campaign-status-badge'
import { RECIPIENT_STATUSES, type TCampaignSearch } from './campaigns-search'

const NO_RECIPIENTS: TCampaignRecipient[] = []
const NO_SORTING: SortingState = []
const IGNORE_SORTING = () => undefined
const ALL_RECIPIENTS = 'all'
const VARIABLES_SHOWN = 3

function VariablesCell({ variables }: { variables: Record<string, string> }) {
  const entries = Object.entries(variables)
  if (entries.length === 0) {
    return <ItemDescription>-</ItemDescription>
  }
  return (
    <div className="flex max-w-md flex-wrap gap-1">
      {entries.slice(0, VARIABLES_SHOWN).map(([key, value]) => (
        <Badge key={key} variant="secondary" className="max-w-48 justify-start font-normal">
          <span className="shrink-0 font-mono">{key}</span>
          <span className="min-w-0 truncate">{value}</span>
        </Badge>
      ))}
      {entries.length > VARIABLES_SHOWN && (
        <Badge variant="outline">+{entries.length - VARIABLES_SHOWN}</Badge>
      )}
    </div>
  )
}

function recipientColumns(draft: boolean): TColumnDef<TCampaignRecipient>[] {
  const columns: TColumnDef<TCampaignRecipient>[] = [
    {
      id: 'recipient',
      enableSorting: false,
      header: 'Recipient',
      cell: ({ row }) => (
        <Item size="xs" className="min-w-44 p-0">
          <ItemContent className="min-w-0">
            <ItemTitle className="max-w-xs truncate font-mono text-xs">
              {row.original.email}
            </ItemTitle>
            {row.original.name && (
              <ItemDescription className="max-w-xs truncate">{row.original.name}</ItemDescription>
            )}
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'status',
      enableSorting: false,
      header: 'Status',
      cell: ({ row }) => <RecipientStatusBadge recipient={row.original} />,
    },
  ]
  if (draft) {
    columns.push({
      id: 'variables',
      enableSorting: false,
      header: 'Variables',
      cell: ({ row }) => <VariablesCell variables={row.original.variables} />,
    })
    return columns
  }
  columns.push(
    {
      id: 'error',
      enableSorting: false,
      header: 'Details',
      cell: ({ row }) => (
        <ItemDescription
          className={cn('line-clamp-1 max-w-xs', row.original.last_error && 'text-destructive')}
        >
          {row.original.last_error ?? (row.original.message_id ? 'Open the message' : '-')}
        </ItemDescription>
      ),
    },
    {
      id: 'updated',
      enableSorting: false,
      header: 'Updated',
      cell: ({ row }) => <TimeCell iso={row.original.updated_at} />,
    },
  )
  return columns
}

type TRecipientsToolbarProps = {
  campaign: TCampaign
  search: string
  onSearchChange: (value: string) => void
  status?: TRecipientStatus
  onStatusChange?: (status?: TRecipientStatus) => void
  actions?: ReactNode
}

function RecipientsToolbar({
  campaign,
  search,
  onSearchChange,
  status,
  onStatusChange,
  actions,
}: TRecipientsToolbarProps) {
  const [draft, setDraft] = useState(search)
  const debounced = useDebouncedValue(draft)
  const tabs = RECIPIENT_STATUSES.filter((item) => campaign.counts[item] > 0 || item === status)

  useEffect(() => {
    if (debounced.trim() !== search.trim()) {
      onSearchChange(debounced)
    }
  }, [debounced, search, onSearchChange])

  return (
    <CardHeader className="border-b py-4">
      <Field orientation="horizontal" className="flex-wrap gap-3">
        {onStatusChange && (
          <Tabs
            value={status ?? ALL_RECIPIENTS}
            onValueChange={(value) =>
              onStatusChange(RECIPIENT_STATUSES.find((item) => item === value))
            }
            className="max-w-full"
          >
            <TabsList
              variant="line"
              className="max-w-full [scrollbar-width:none] justify-start overflow-x-auto overflow-y-hidden"
            >
              <TabsTrigger value={ALL_RECIPIENTS}>
                All
                <Badge variant="secondary">{campaign.counts.total}</Badge>
              </TabsTrigger>
              {tabs.map((item) => (
                <TabsTrigger key={item} value={item}>
                  {RECIPIENT_STATUS_LABELS[item]}
                  <Badge variant={item === 'failed' ? 'destructive' : 'secondary'}>
                    {campaign.counts[item]}
                  </Badge>
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
        <InputGroup className="w-full sm:w-72">
          <InputGroupInput
            aria-label="Search recipients"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search address or name"
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        {actions && <div className="flex gap-2 sm:ml-auto">{actions}</div>}
      </Field>
    </CardHeader>
  )
}

type TCampaignRecipientsTableProps = {
  campaign: TCampaign
  search: TCampaignSearch
  onSearchChange: (patch: Partial<TCampaignSearch>) => void
  live: boolean
  statusTabs: boolean
  actions?: ReactNode
  onRowClick?: (recipient: TCampaignRecipient) => void
  className?: string
}

export function CampaignRecipientsTable({
  campaign,
  search,
  onSearchChange,
  live,
  statusTabs,
  actions,
  onRowClick,
  className,
}: TCampaignRecipientsTableProps) {
  const status = statusTabs ? search.rstatus : undefined
  const params = useMemo<TRecipientParams>(
    () => ({
      status,
      q: search.rq || undefined,
      page: search.page ?? 1,
      per_page: search.per_page ?? 20,
    }),
    [status, search.rq, search.page, search.per_page],
  )
  const recipients = useCampaignRecipients(campaign.id, params, live)
  const draft = campaign.status === 'draft'
  const columns = useMemo(() => recipientColumns(draft), [draft])
  const setQuery = useCallback(
    (rq: string) => onSearchChange({ rq: rq || undefined, page: undefined }),
    [onSearchChange],
  )
  const filtered = Boolean(status || search.rq)

  return (
    <Card className={cn(PAGE_GUTTER, 'gap-0 py-0', className ?? 'mb-6')}>
      <RecipientsToolbar
        campaign={campaign}
        search={search.rq ?? ''}
        onSearchChange={setQuery}
        status={status}
        onStatusChange={
          statusTabs ? (next) => onSearchChange({ rstatus: next, page: undefined }) : undefined
        }
        actions={actions}
      />
      {recipients.isError ? (
        <CardContent className="py-4">
          <Alert variant="destructive">
            <AlertTitle>Could not load the recipients</AlertTitle>
            <AlertDescription>{errorMessage(recipients.error)}</AlertDescription>
          </Alert>
        </CardContent>
      ) : (
        <DataTable
          columns={columns}
          data={recipients.data?.data ?? NO_RECIPIENTS}
          pagination={recipients.data?.pagination}
          sorting={NO_SORTING}
          onSortingChange={IGNORE_SORTING}
          onPageChange={(page) => onSearchChange({ page })}
          onPageSizeChange={(perPage) => onSearchChange({ per_page: perPage, page: undefined })}
          getRowId={(recipient) => recipient.id}
          loading={recipients.isPending}
          fetching={recipients.isPlaceholderData}
          onRowClick={onRowClick}
          empty={
            <EmptyState
              icon={filtered ? SearchXIcon : UsersIcon}
              title={filtered ? 'Nobody matches' : 'No recipients yet'}
              description={
                filtered
                  ? 'Clear the search or pick another status.'
                  : 'Paste addresses or upload a CSV above.'
              }
            />
          }
        />
      )}
    </Card>
  )
}
