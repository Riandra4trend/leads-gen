import type { SortingState } from '@tanstack/react-table'
import { PlusIcon, SearchIcon, SearchXIcon, ShieldCheckIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  useRemoveSuppression,
  useSuppressions,
  type TSuppression,
  type TSuppressionParams,
  type TSuppressionReason,
} from '@/apis/suppressions'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { DataTable } from '@/components/features/shared/data-table/data-table'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { AddSuppressionDialog } from './add-suppression-dialog'
import { SUPPRESSION_REASON_VALUES, type TSuppressionsSearch } from './settings-search'
import { SUPPRESSION_REASONS, suppressionColumns } from './suppression-columns'

const NO_SUPPRESSIONS: TSuppression[] = []
const NO_SORTING: SortingState = []
const IGNORE_SORTING = () => undefined
const ALL_REASONS = 'ALL'

const REMOVE_WARNINGS: Record<TSuppressionReason, string> = {
  manual: 'can receive mail from Leads Gen again.',
  bounce: 'bounced before. Mail to it may bounce again and hurt your sending reputation.',
  complaint: 'reported a message as spam. Emailing it again can get your domain blocked.',
  provider: 'was blocked by Resend. Sends to it may keep failing.',
}

type TSuppressionsToolbarProps = {
  search: string
  onSearchChange: (value: string) => void
  reason?: TSuppressionReason
  onReasonChange: (reason?: TSuppressionReason) => void
  onAdd: () => void
}

function SuppressionsToolbar({
  search,
  onSearchChange,
  reason,
  onReasonChange,
  onAdd,
}: TSuppressionsToolbarProps) {
  const [draft, setDraft] = useState(search)
  const debounced = useDebouncedValue(draft)

  useEffect(() => {
    if (debounced.trim() !== search.trim()) {
      onSearchChange(debounced)
    }
  }, [debounced, search, onSearchChange])

  return (
    <CardHeader className="border-b py-4">
      <Field orientation="horizontal" className="flex-wrap gap-3">
        <InputGroup className="w-full sm:w-72">
          <InputGroupInput
            aria-label="Search suppressions"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search address or domain"
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        <Select
          value={reason ?? ALL_REASONS}
          onValueChange={(value) =>
            onReasonChange(SUPPRESSION_REASON_VALUES.find((item) => item === value))
          }
        >
          <SelectTrigger className="w-44 shrink-0" aria-label="Filter by reason">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_REASONS}>All reasons</SelectItem>
            {SUPPRESSION_REASON_VALUES.map((item) => (
              <SelectItem key={item} value={item}>
                {SUPPRESSION_REASONS[item].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button className="sm:ml-auto" onClick={onAdd}>
          <PlusIcon />
          Add suppression
        </Button>
      </Field>
    </CardHeader>
  )
}

type TSuppressionsPageProps = {
  search: TSuppressionsSearch
  onSearchChange: (patch: Partial<TSuppressionsSearch>) => void
}

export function SuppressionsPage({ search, onSearchChange }: TSuppressionsPageProps) {
  const params = useMemo<TSuppressionParams>(
    () => ({
      q: search.q || undefined,
      reason: search.reason,
      page: search.page ?? 1,
      per_page: search.per_page ?? 20,
    }),
    [search.q, search.reason, search.page, search.per_page],
  )
  const suppressions = useSuppressions(params)
  const remove = useRemoveSuppression()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<TSuppression | null>(null)
  const columns = useMemo(() => suppressionColumns(setRemoving), [])
  const setQuery = useCallback(
    (q: string) => onSearchChange({ q: q || undefined, page: undefined }),
    [onSearchChange],
  )
  const filtered = Boolean(search.q || search.reason)

  const confirmRemove = () => {
    if (!removing) {
      return
    }
    const { address } = removing
    setRemoving(null)
    remove.mutate(address, {
      onSuccess: () => toast(`${address} can receive mail again`),
      onError: (error) =>
        toast.error('Could not remove the suppression', { description: errorMessage(error) }),
    })
  }

  return (
    <>
      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <SuppressionsToolbar
          search={search.q ?? ''}
          onSearchChange={setQuery}
          reason={search.reason}
          onReasonChange={(reason) => onSearchChange({ reason, page: undefined })}
          onAdd={() => setAdding(true)}
        />
        {suppressions.isError ? (
          <CardContent className="py-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load suppressions</AlertTitle>
              <AlertDescription>{errorMessage(suppressions.error)}</AlertDescription>
            </Alert>
          </CardContent>
        ) : (
          <DataTable
            columns={columns}
            data={suppressions.data?.data ?? NO_SUPPRESSIONS}
            pagination={suppressions.data?.pagination}
            sorting={NO_SORTING}
            onSortingChange={IGNORE_SORTING}
            onPageChange={(page) => onSearchChange({ page })}
            onPageSizeChange={(perPage) => onSearchChange({ per_page: perPage, page: undefined })}
            getRowId={(suppression) => suppression.address}
            loading={suppressions.isPending}
            fetching={suppressions.isPlaceholderData}
            empty={
              <EmptyState
                icon={filtered ? SearchXIcon : ShieldCheckIcon}
                title={filtered ? 'Nothing matches these filters' : 'Nobody is suppressed'}
                description={
                  filtered
                    ? 'Clear the search or pick another reason.'
                    : 'Bounces and spam complaints are added automatically. You can also add addresses yourself.'
                }
              />
            }
          />
        )}
      </Card>
      <AddSuppressionDialog open={adding} onOpenChange={setAdding} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title="Remove this suppression?"
        description={removing ? `${removing.address} ${REMOVE_WARNINGS[removing.reason]}` : ''}
        confirmLabel="Remove"
        destructive
        onConfirm={confirmRemove}
      />
    </>
  )
}
