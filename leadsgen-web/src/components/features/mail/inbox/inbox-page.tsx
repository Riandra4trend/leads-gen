import type { SortingState } from '@tanstack/react-table'
import { CircleAlertIcon, InboxIcon, SearchXIcon } from 'lucide-react'
import { useCallback, useMemo } from 'react'
import { useInbox, type TInboundSummary, type TInboxParams } from '@/apis/inbox'
import { useSettings } from '@/apis/settings'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { DataTable } from '@/components/features/shared/data-table/data-table'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { InboundSheet } from './inbound-sheet'
import { useInboundActions } from './inbox-actions'
import { inboxColumns } from './inbox-columns'
import type { TInboxSearch } from './inbox-search'
import { InboxToolbar } from './inbox-toolbar'

const NO_MESSAGES: TInboundSummary[] = []
const NO_SORTING: SortingState = []
const IGNORE_SORTING = () => undefined

type TInboxPageProps = {
  search: TInboxSearch
  onSearchChange: (patch: Partial<TInboxSearch>) => void
}

export function InboxPage({ search, onSearchChange }: TInboxPageProps) {
  const { data: settings } = useSettings()
  const params = useMemo<TInboxParams>(
    () => ({
      view: search.view,
      to: search.to,
      q: search.q || undefined,
      page: search.page ?? 1,
      per_page: search.per_page ?? 20,
    }),
    [search.view, search.to, search.q, search.page, search.per_page],
  )
  const inbox = useInbox(params)
  const actions = useInboundActions()
  const { execute } = actions
  const columns = useMemo(() => inboxColumns(execute), [execute])
  const rows = inbox.data?.data ?? NO_MESSAGES
  const addresses = useMemo(() => {
    const known = new Set(settings?.identities?.map((identity) => identity.address) ?? [])
    for (const row of rows) {
      known.add(row.envelope_to)
    }
    if (search.to) {
      known.add(search.to)
    }
    return [...known].sort()
  }, [settings?.identities, rows, search.to])
  const setQuery = useCallback(
    (q: string) => onSearchChange({ q: q || undefined, page: undefined }),
    [onSearchChange],
  )
  const forwardFailures = rows.filter((row) => row.forward_status === 'failed').length
  const filtered = Boolean(search.q || search.to)

  return (
    <>
      <PageHeader
        className={cn(PAGE_GUTTER, 'mt-6')}
        title="Inbox"
        description="Mail routed to your weaveward.com addresses. Gmail still gets a copy."
      />
      {forwardFailures > 0 && (
        <Alert variant="destructive" className={cn(PAGE_GUTTER, 'w-auto')}>
          <CircleAlertIcon />
          <AlertTitle>
            {forwardFailures === 1
              ? '1 message was not forwarded to Gmail'
              : `${forwardFailures} messages were not forwarded to Gmail`}
          </AlertTitle>
          <AlertDescription>Read them here. Gmail did not get a copy.</AlertDescription>
        </Alert>
      )}
      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <InboxToolbar
          view={search.view ?? 'inbox'}
          onViewChange={(view) =>
            onSearchChange({ view: view === 'inbox' ? undefined : view, page: undefined })
          }
          search={search.q ?? ''}
          onSearchChange={setQuery}
          to={search.to}
          addresses={addresses}
          onToChange={(to) => onSearchChange({ to, page: undefined })}
        />
        {inbox.isError ? (
          <CardContent className="py-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load the inbox</AlertTitle>
              <AlertDescription>{errorMessage(inbox.error)}</AlertDescription>
            </Alert>
          </CardContent>
        ) : (
          <DataTable
            columns={columns}
            data={rows}
            pagination={inbox.data?.pagination}
            sorting={NO_SORTING}
            onSortingChange={IGNORE_SORTING}
            onPageChange={(page) => onSearchChange({ page })}
            onPageSizeChange={(perPage) => onSearchChange({ per_page: perPage, page: undefined })}
            getRowId={(message) => message.id}
            loading={inbox.isPending}
            fetching={inbox.isPlaceholderData}
            onRowClick={(message) => onSearchChange({ id: message.id })}
            empty={
              <EmptyState
                icon={filtered ? SearchXIcon : InboxIcon}
                title={filtered ? 'Nothing matches this search' : 'No mail here'}
                description={
                  filtered
                    ? 'Clear the search or pick another address.'
                    : 'Mail sent to your weaveward.com addresses shows up here.'
                }
              />
            }
          />
        )}
      </Card>
      <InboundSheet id={search.id ?? null} onClose={() => onSearchChange({ id: undefined })} />
      <ConfirmDialog {...actions.confirmProps} />
    </>
  )
}
