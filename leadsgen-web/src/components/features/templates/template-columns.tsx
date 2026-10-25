import { CopyIcon, MoreHorizontalIcon, PencilIcon, Trash2Icon } from 'lucide-react'
import type { TTemplate } from '@/apis/templates'
import { DataTableColumnHeader } from '@/components/features/shared/data-table/data-table-column-header'
import type { TColumnDef } from '@/components/features/shared/data-table/features'
import { TimeCell } from '@/components/features/shared/time-cell'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { placeholderToken } from '@/libs/placeholders'

const VARIABLES_SHOWN = 3

export type TTemplateAction = 'edit' | 'duplicate' | 'delete'

type TTemplateActionsProps = {
  template: TTemplate
  onAction: (action: TTemplateAction, template: TTemplate) => void
}

function TemplateActions({ template, onAction }: TTemplateActionsProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Actions for ${template.name}`}
          onClick={(event) => event.stopPropagation()}
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onClick={(event) => event.stopPropagation()}>
        <DropdownMenuItem onSelect={() => onAction('edit', template)}>
          <PencilIcon />
          Edit
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAction('duplicate', template)}>
          <CopyIcon />
          Duplicate
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onSelect={() => onAction('delete', template)}>
          <Trash2Icon />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function authorOf(template: TTemplate): string {
  const user = template.updated_by ?? template.created_by
  return user ? user.name || user.email.split('@')[0] : 'Someone'
}

export function templateColumns(
  onAction: (action: TTemplateAction, template: TTemplate) => void,
): TColumnDef<TTemplate>[] {
  return [
    {
      id: 'name',
      accessorKey: 'name',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Template" />,
      cell: ({ row }) => (
        <Item size="xs" className="min-w-48 p-0">
          <ItemContent className="min-w-0">
            <ItemTitle className="max-w-xs truncate">{row.original.name}</ItemTitle>
            <ItemDescription className="line-clamp-1 max-w-sm">
              {row.original.subject || '(no subject)'}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'variables',
      enableSorting: false,
      header: 'Variables',
      cell: ({ row }) => {
        const { variables } = row.original
        if (variables.length === 0) {
          return <ItemDescription>-</ItemDescription>
        }
        return (
          <div className="flex max-w-xs flex-wrap gap-1">
            {variables.slice(0, VARIABLES_SHOWN).map((name) => (
              <Badge key={name} variant="secondary" className="font-mono">
                {placeholderToken(name)}
              </Badge>
            ))}
            {variables.length > VARIABLES_SHOWN && (
              <Badge variant="outline">+{variables.length - VARIABLES_SHOWN}</Badge>
            )}
          </div>
        )
      },
    },
    {
      id: 'updated_at',
      accessorKey: 'updated_at',
      header: ({ column }) => <DataTableColumnHeader column={column} title="Updated" />,
      cell: ({ row }) => (
        <Item size="xs" className="p-0">
          <ItemContent className="gap-0">
            <TimeCell iso={row.original.updated_at} />
            <ItemDescription className="text-xs whitespace-nowrap">
              by {authorOf(row.original)}
            </ItemDescription>
          </ItemContent>
        </Item>
      ),
    },
    {
      id: 'actions',
      enableSorting: false,
      header: () => <ItemDescription className="sr-only">Actions</ItemDescription>,
      cell: ({ row }) => <TemplateActions template={row.original} onAction={onAction} />,
    },
  ]
}
