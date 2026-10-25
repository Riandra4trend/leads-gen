import { LayoutTemplateIcon, SearchXIcon } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  useCreateTemplate,
  useRemoveTemplate,
  useTemplates,
  type TTemplate,
  type TTemplateParams,
  type TTemplateSort,
} from '@/apis/templates'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { DataTable } from '@/components/features/shared/data-table/data-table'
import { fromSortingState, toSortingState } from '@/components/features/shared/data-table/sorting'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { PageHeader } from '@/components/layout/page-header'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { errorCode, errorMessage } from '@/libs/axios'
import { templateColumns, type TTemplateAction } from './template-columns'
import { copyName } from './template-schema'
import { TemplateSheet } from './template-sheet'
import type { TTemplatesSearch } from './templates-search'
import { TemplatesToolbar } from './templates-toolbar'

const NO_TEMPLATES: TTemplate[] = []

type TTemplatesPageProps = {
  search: TTemplatesSearch
  onSearchChange: (patch: Partial<TTemplatesSearch>) => void
}

export function TemplatesPage({ search, onSearchChange }: TTemplatesPageProps) {
  const params = useMemo<TTemplateParams>(
    () => ({
      q: search.q || undefined,
      sort: search.sort,
      order: search.order,
      page: search.page ?? 1,
      per_page: search.per_page ?? 20,
    }),
    [search.q, search.sort, search.order, search.page, search.per_page],
  )
  const templates = useTemplates(params)
  const create = useCreateTemplate()
  const remove = useRemoveTemplate()
  const [deleting, setDeleting] = useState<TTemplate | null>(null)
  const { mutate: createTemplate } = create

  const onAction = useCallback(
    (action: TTemplateAction, template: TTemplate) => {
      if (action === 'edit') {
        onSearchChange({ id: template.id })
        return
      }
      if (action === 'delete') {
        setDeleting(template)
        return
      }
      createTemplate(
        { name: copyName(template.name), subject: template.subject, body: template.body },
        {
          onSuccess: (copy) => {
            toast.success(`Created ${copy.name}`)
            onSearchChange({ id: copy.id })
          },
          onError: (error) =>
            toast.error('Could not duplicate the template', {
              description:
                errorCode(error) === 'duplicate'
                  ? `A template named "${copyName(template.name)}" already exists. Rename it first.`
                  : errorMessage(error),
            }),
        },
      )
    },
    [createTemplate, onSearchChange],
  )
  const columns = useMemo(() => templateColumns(onAction), [onAction])
  const sorting = useMemo(
    () => toSortingState(search.sort, search.order),
    [search.sort, search.order],
  )
  const setQuery = useCallback(
    (q: string) => onSearchChange({ q: q || undefined, page: undefined }),
    [onSearchChange],
  )

  const confirmDelete = () => {
    if (!deleting) {
      return
    }
    const template = deleting
    setDeleting(null)
    remove.mutate(template.id, {
      onSuccess: () => toast(`Deleted ${template.name}`),
      onError: (error) =>
        toast.error('Could not delete the template', { description: errorMessage(error) }),
    })
  }

  return (
    <>
      <PageHeader
        className={cn(PAGE_GUTTER, 'mt-6')}
        title="Templates"
        description="Reusable subjects and messages with {{placeholders}} for compose and campaigns."
      />
      <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
        <TemplatesToolbar
          search={search.q ?? ''}
          onSearchChange={setQuery}
          onCreate={() => onSearchChange({ id: 'new' })}
        />
        {templates.isError ? (
          <CardContent className="py-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load templates</AlertTitle>
              <AlertDescription>{errorMessage(templates.error)}</AlertDescription>
            </Alert>
          </CardContent>
        ) : (
          <DataTable
            columns={columns}
            data={templates.data?.data ?? NO_TEMPLATES}
            pagination={templates.data?.pagination}
            sorting={sorting}
            onSortingChange={(next) =>
              onSearchChange({ ...fromSortingState<TTemplateSort>(next), page: undefined })
            }
            onPageChange={(page) => onSearchChange({ page })}
            onPageSizeChange={(perPage) => onSearchChange({ per_page: perPage, page: undefined })}
            getRowId={(template) => template.id}
            loading={templates.isPending}
            fetching={templates.isPlaceholderData}
            onRowClick={(template) => onSearchChange({ id: template.id })}
            empty={
              <EmptyState
                icon={search.q ? SearchXIcon : LayoutTemplateIcon}
                title={search.q ? 'Nothing matches this search' : 'No templates yet'}
                description={
                  search.q
                    ? 'Try another word from the name or subject.'
                    : 'Save a subject and message you send often, then insert it in compose or a campaign.'
                }
              />
            }
          />
        )}
      </Card>
      <TemplateSheet
        selected={search.id ?? null}
        onClose={() => onSearchChange({ id: undefined })}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete this template?"
        description={`"${deleting?.name ?? ''}" is removed for everyone. Campaigns that used it keep their own copy.`}
        confirmLabel="Delete"
        destructive
        onConfirm={confirmDelete}
      />
    </>
  )
}
