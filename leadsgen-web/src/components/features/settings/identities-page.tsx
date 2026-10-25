import type { SortingState } from '@tanstack/react-table'
import {
  AtSignIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  StarIcon,
  Trash2Icon,
} from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  useIdentities,
  useRemoveIdentity,
  useUpdateIdentity,
  type TIdentity,
} from '@/apis/identities'
import { useSettings } from '@/apis/settings'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { DataTable } from '@/components/features/shared/data-table/data-table'
import type { TColumnDef } from '@/components/features/shared/data-table/features'
import { EmptyState } from '@/components/features/shared/empty-state'
import { TimeCell } from '@/components/features/shared/time-cell'
import { TONE_CLASSES } from '@/components/features/shared/tone'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardAction,
} from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { IdentitySheet } from './identity-sheet'
import type { TIdentitiesSearch } from './settings-search'

const NO_IDENTITIES: TIdentity[] = []
const NO_DOMAINS: string[] = []
const NO_SORTING: SortingState = []
const IGNORE = () => undefined

type TIdentityAction = 'edit' | 'default' | 'delete'

type TIdentityActionsProps = {
  identity: TIdentity
  onAction: (action: TIdentityAction, identity: TIdentity) => void
}

function IdentityActions({ identity, onAction }: TIdentityActionsProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${identity.address}`}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
        <DropdownMenuItem onSelect={() => onAction('edit', identity)}>
          <PencilIcon />
          Edit
        </DropdownMenuItem>
        {!identity.is_default && (
          <DropdownMenuItem onSelect={() => onAction('default', identity)}>
            <StarIcon />
            Make default
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onAction('delete', identity)}>
          <Trash2Icon />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function identityColumns(
  onAction: (action: TIdentityAction, identity: TIdentity) => void,
): TColumnDef<TIdentity>[] {
  return [
    {
      id: 'address',
      enableSorting: false,
      header: 'Address',
      cell: ({ row }) => (
        <Item size="xs" className="min-w-48 p-0">
          <ItemContent className="min-w-0">
            <ItemTitle className="max-w-xs truncate font-mono text-xs">
              {row.original.address}
              {row.original.is_default && (
                <Badge variant="outline" className={TONE_CLASSES.primary}>
                  <StarIcon />
                  Default
                </Badge>
              )}
            </ItemTitle>
            <ItemDescription className="max-w-xs truncate">
              {row.original.display_name || 'No display name'}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'signature',
      enableSorting: false,
      header: 'Signature',
      cell: ({ row }) => (
        <ItemDescription className="line-clamp-1 max-w-xs">
          {row.original.signature.split('\n')[0] || '-'}
        </ItemDescription>
      ),
    },
    {
      id: 'updated_at',
      enableSorting: false,
      header: 'Updated',
      cell: ({ row }) => <TimeCell iso={row.original.updated_at} />,
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <ItemDescription className="sr-only">Actions</ItemDescription>,
      cell: ({ row }) => <IdentityActions identity={row.original} onAction={onAction} />,
    },
  ]
}

type TIdentitiesPageProps = {
  search: TIdentitiesSearch
  onSearchChange: (patch: Partial<TIdentitiesSearch>) => void
}

export function IdentitiesPage({ search, onSearchChange }: TIdentitiesPageProps) {
  const { data: settings } = useSettings()
  const identities = useIdentities()
  const update = useUpdateIdentity()
  const remove = useRemoveIdentity()
  const [deleting, setDeleting] = useState<TIdentity | null>(null)
  const { mutate: updateIdentity } = update
  const domains = settings?.sender_domains ?? NO_DOMAINS

  const onAction = useCallback(
    (action: TIdentityAction, identity: TIdentity) => {
      if (action === 'edit') {
        onSearchChange({ id: identity.id })
        return
      }
      if (action === 'delete') {
        setDeleting(identity)
        return
      }
      updateIdentity(
        { id: identity.id, is_default: true },
        {
          onSuccess: () => toast(`${identity.address} is now the default sender`),
          onError: (error) =>
            toast.error('Could not change the default', { description: errorMessage(error) }),
        },
      )
    },
    [onSearchChange, updateIdentity],
  )
  const columns = useMemo(() => identityColumns(onAction), [onAction])

  const confirmDelete = () => {
    if (!deleting) {
      return
    }
    const identity = deleting
    setDeleting(null)
    remove.mutate(identity.id, {
      onSuccess: () => toast(`Deleted ${identity.address}`),
      onError: (error) =>
        toast.error('Could not delete the identity', { description: errorMessage(error) }),
    })
  }

  return (
    <>
      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <CardHeader className="border-b py-4">
          <CardTitle>Sender identities</CardTitle>
          <CardDescription>
            Saved senders for compose. Any address on {domains.join(', ') || 'a sender domain'} can
            send, with or without an identity.
          </CardDescription>
          <CardAction>
            <Button onClick={() => onSearchChange({ id: 'new' })}>
              <PlusIcon />
              New identity
            </Button>
          </CardAction>
        </CardHeader>
        {identities.isError ? (
          <CardContent className="py-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load identities</AlertTitle>
              <AlertDescription>{errorMessage(identities.error)}</AlertDescription>
            </Alert>
          </CardContent>
        ) : (
          <DataTable
            columns={columns}
            data={identities.data ?? NO_IDENTITIES}
            pagination={undefined}
            sorting={NO_SORTING}
            onSortingChange={IGNORE}
            onPageChange={IGNORE}
            onPageSizeChange={IGNORE}
            getRowId={(identity) => identity.id}
            loading={identities.isPending}
            onRowClick={(identity) => onSearchChange({ id: identity.id })}
            empty={
              <EmptyState
                icon={AtSignIcon}
                title="No identities yet"
                description="Add the addresses you send from often, with a display name and signature."
              />
            }
          />
        )}
      </Card>
      <IdentitySheet
        selected={search.id ?? null}
        identities={identities.data}
        domains={domains}
        onClose={() => onSearchChange({ id: undefined })}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this identity?"
        description={`${deleting?.address ?? ''} stays usable as a sender; only its saved name and signature are removed.`}
        confirmLabel="Delete"
        destructive
        onConfirm={confirmDelete}
      />
    </>
  )
}
