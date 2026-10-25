import { Trash2Icon } from 'lucide-react'
import type { TSuppression, TSuppressionReason } from '@/apis/suppressions'
import type { TColumnDef } from '@/components/features/shared/data-table/features'
import { TimeCell } from '@/components/features/shared/time-cell'
import { TONE_CLASSES, type TTone } from '@/components/features/shared/tone'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'

export const SUPPRESSION_REASONS: Record<TSuppressionReason, { label: string; tone: TTone }> = {
  manual: { label: 'Added by hand', tone: 'muted' },
  bounce: { label: 'Bounced', tone: 'destructive' },
  complaint: { label: 'Spam complaint', tone: 'destructive' },
  provider: { label: 'Blocked by Resend', tone: 'warning' },
}

function addedBy(suppression: TSuppression): string {
  if (suppression.created_by) {
    return suppression.created_by.name || suppression.created_by.email.split('@')[0]
  }
  return suppression.reason === 'manual' ? 'Someone' : 'Resend'
}

export function suppressionColumns(
  onRemove: (suppression: TSuppression) => void,
): TColumnDef<TSuppression>[] {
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
            </ItemTitle>
            {row.original.address.startsWith('@') && (
              <ItemDescription>Every address on this domain</ItemDescription>
            )}
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'reason',
      enableSorting: false,
      header: 'Reason',
      cell: ({ row }) => {
        const style = SUPPRESSION_REASONS[row.original.reason]
        return (
          <Badge variant="outline" className={TONE_CLASSES[style.tone]}>
            {style.label}
          </Badge>
        )
      },
    },
    {
      id: 'detail',
      enableSorting: false,
      header: 'Note',
      cell: ({ row }) => (
        <ItemDescription className="line-clamp-1 max-w-xs">
          {row.original.detail || '-'}
        </ItemDescription>
      ),
    },
    {
      id: 'created_at',
      enableSorting: false,
      header: 'Added',
      cell: ({ row }) => (
        <Item size="xs" className="p-0">
          <ItemContent className="gap-0">
            <TimeCell iso={row.original.created_at} />
            <ItemDescription className="text-xs whitespace-nowrap">
              by {addedBy(row.original)}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <ItemDescription className="sr-only">Actions</ItemDescription>,
      cell: ({ row }) => (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Remove ${row.original.address}`}
          onClick={() => onRemove(row.original)}
        >
          <Trash2Icon />
        </Button>
      ),
    },
  ]
}
