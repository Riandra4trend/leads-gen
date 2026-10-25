import type { SortingState } from '@tanstack/react-table'
import {
  CalendarClockIcon,
  CircleAlertIcon,
  FileTextIcon,
  SearchXIcon,
  SendIcon,
  SquarePenIcon,
  type LucideIcon,
} from 'lucide-react'
import { useCallback, useMemo } from 'react'
import {
  useMailCounts,
  useMessages,
  type TMessageParams,
  type TMessageSort,
  type TMessageSummary,
} from '@/apis/messages'
import { useCompose } from '@/components/features/mail/compose/compose-provider'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { DataTable } from '@/components/features/shared/data-table/data-table'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import type { TSortOrder } from '@/types/pagination'
import type { TMessageListSearch } from './mail-search'
import { useMessageActions } from './message-actions'
import { messageColumns, type TMessageListBox } from './message-columns'
import { MessageSheet } from './message-sheet'
import { MessageToolbar } from './message-toolbar'

const NO_MESSAGES: TMessageSummary[] = []
const NO_SORTING: SortingState = []
const IGNORE_SORTING = () => undefined

type TBoxCopy = {
  title: string
  description: string
  emptyTitle: string
  emptyDescription: string
  icon: LucideIcon
}

const BOX_COPY: Record<TMessageListBox, TBoxCopy> = {
  drafts: {
    title: 'Drafts',
    description: 'Messages you started and have not sent yet. Drafts save automatically.',
    emptyTitle: 'No drafts',
    emptyDescription: 'Press C to write one.',
    icon: FileTextIcon,
  },
  scheduled: {
    title: 'Scheduled',
    description: 'Messages waiting for their send time, shown in your time zone.',
    emptyTitle: 'Nothing scheduled',
    emptyDescription: 'Choose Schedule in Compose to send a message later.',
    icon: CalendarClockIcon,
  },
  sent: {
    title: 'Sent',
    description: 'Everything sent from Leads Gen, including replies, campaigns and outreach.',
    emptyTitle: 'Nothing sent yet',
    emptyDescription: 'Messages appear here once they are sent.',
    icon: SendIcon,
  },
  outbox: {
    title: 'Sent',
    description: 'Messages being sent or waiting for another attempt.',
    emptyTitle: 'All caught up',
    emptyDescription: 'Nothing is waiting to be sent.',
    icon: SendIcon,
  },
  failed: {
    title: 'Sent',
    description: 'Messages that could not be sent. Retry them or duplicate them as drafts.',
    emptyTitle: 'No failed messages',
    emptyDescription: 'Messages that fail after every attempt show up here.',
    icon: CircleAlertIcon,
  },
}

const BOX_SORT: Record<TMessageListBox, { sort: TMessageSort; order: TSortOrder }> = {
  drafts: { sort: 'updated_at', order: 'desc' },
  scheduled: { sort: 'scheduled_at', order: 'asc' },
  sent: { sort: 'sent_at', order: 'desc' },
  outbox: { sort: 'next_attempt_at', order: 'asc' },
  failed: { sort: 'updated_at', order: 'desc' },
}

type TMessageListPageProps = {
  box: TMessageListBox
  search: TMessageListSearch
  onSearchChange: (patch: Partial<TMessageListSearch>) => void
}

export function MessageListPage({ box, search, onSearchChange }: TMessageListPageProps) {
  const sentTabs = box === 'sent' || box === 'outbox' || box === 'failed'
  const kind = sentTabs ? search.kind : undefined
  const params = useMemo<TMessageParams>(
    () => ({
      box,
      kind,
      q: search.q || undefined,
      ...BOX_SORT[box],
      page: search.page ?? 1,
      per_page: search.per_page ?? 20,
    }),
    [box, kind, search.q, search.page, search.per_page],
  )
  const messages = useMessages(params)
  const counts = useMailCounts()
  const { openCompose } = useCompose()
  const actions = useMessageActions()
  const { execute } = actions
  const columns = useMemo(() => messageColumns(box, execute), [box, execute])
  const setQuery = useCallback(
    (q: string) => onSearchChange({ q: q || undefined, page: undefined }),
    [onSearchChange],
  )
  const copy = BOX_COPY[box]
  const filtered = Boolean(search.q || kind)

  return (
    <>
      <PageHeader
        className={cn(PAGE_GUTTER, 'mt-6')}
        title={copy.title}
        description={copy.description}
        actions={
          <Button onClick={() => openCompose()}>
            <SquarePenIcon />
            Compose
          </Button>
        }
      />
      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <MessageToolbar
          box={box}
          counts={counts.data}
          search={search.q ?? ''}
          onSearchChange={setQuery}
          kind={kind}
          onKindChange={(next) => onSearchChange({ kind: next, page: undefined })}
          onTabChange={(tab) =>
            onSearchChange({
              tab: tab === 'sent' ? undefined : tab,
              page: undefined,
              id: undefined,
            })
          }
        />
        {messages.isError ? (
          <CardContent className="py-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load messages</AlertTitle>
              <AlertDescription>{errorMessage(messages.error)}</AlertDescription>
            </Alert>
          </CardContent>
        ) : (
          <DataTable
            columns={columns}
            data={messages.data?.data ?? NO_MESSAGES}
            pagination={messages.data?.pagination}
            sorting={NO_SORTING}
            onSortingChange={IGNORE_SORTING}
            onPageChange={(page) => onSearchChange({ page })}
            onPageSizeChange={(perPage) => onSearchChange({ per_page: perPage, page: undefined })}
            getRowId={(message) => message.id}
            loading={messages.isPending}
            fetching={messages.isPlaceholderData}
            onRowClick={(message) =>
              box === 'drafts'
                ? openCompose({ draftId: message.id })
                : onSearchChange({ id: message.id })
            }
            empty={
              <EmptyState
                icon={filtered ? SearchXIcon : copy.icon}
                title={filtered ? 'Nothing matches this search' : copy.emptyTitle}
                description={
                  filtered ? 'Clear the search or pick another source.' : copy.emptyDescription
                }
              />
            }
          />
        )}
      </Card>
      {box !== 'drafts' && (
        <MessageSheet id={search.id ?? null} onClose={() => onSearchChange({ id: undefined })} />
      )}
      <ConfirmDialog {...actions.confirmProps} />
    </>
  )
}
