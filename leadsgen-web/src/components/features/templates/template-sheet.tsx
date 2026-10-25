import { RefreshCwIcon, SaveIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useCreateTemplate, useTemplate, useUpdateTemplate, type TTemplate } from '@/apis/templates'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { FieldDescription, FieldGroup } from '@/components/ui/field'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { errorCode, errorFields, errorMessage } from '@/libs/axios'
import { formatRelative } from '@/libs/datetime'
import { fieldErrorsFor } from '@/libs/form'
import { TemplateFields } from './template-fields'
import { EMPTY_TEMPLATE, type TTemplateDraft } from './template-schema'
import { useTemplateForm, type TTemplateFieldErrors } from './use-template-form'

const TEMPLATE_FIELDS = ['name', 'subject', 'body'] as const

type TTemplateSheetProps = {
  selected: string | null
  onClose: () => void
}

function editorName(template: TTemplate): string {
  const user = template.updated_by ?? template.created_by
  return user ? user.name || user.email : 'someone'
}

export function TemplateSheet({ selected, onClose }: TTemplateSheetProps) {
  const id = selected !== null && selected !== 'new' ? selected : null
  const template = useTemplate(id)
  const [revision, setRevision] = useState(0)
  const creating = selected === 'new'

  const reload = async () => {
    await template.refetch()
    setRevision((current) => current + 1)
  }

  return (
    <Sheet open={selected !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b">
          <SheetTitle className="pr-8">
            {creating ? 'New template' : (template.data?.name ?? 'Template')}
          </SheetTitle>
          <SheetDescription>Reuse a subject and message in compose and campaigns.</SheetDescription>
        </SheetHeader>
        {id !== null && template.isPending && (
          <FieldGroup className="gap-4 p-4">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-64 w-full" />
          </FieldGroup>
        )}
        {id !== null && template.isError && (
          <FieldGroup className="p-4">
            <Alert variant="destructive">
              <AlertTitle>Could not open this template</AlertTitle>
              <AlertDescription>{errorMessage(template.error)}</AlertDescription>
            </Alert>
          </FieldGroup>
        )}
        {(creating || (id !== null && template.data)) && (
          <TemplateForm
            key={creating ? 'new' : `${id}:${revision}`}
            template={creating ? null : (template.data ?? null)}
            onDone={onClose}
            onReload={() => void reload()}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

type TTemplateFormProps = {
  template: TTemplate | null
  onDone: () => void
  onReload: () => void
}

function TemplateForm({ template, onDone, onReload }: TTemplateFormProps) {
  const create = useCreateTemplate()
  const update = useUpdateTemplate()
  const [conflict, setConflict] = useState(false)
  const pending = create.isPending || update.isPending

  const save = (value: TTemplateDraft, setFieldErrors: (fields: TTemplateFieldErrors) => void) => {
    const failed = (error: unknown) => {
      const code = errorCode(error)
      if (code === 'duplicate') {
        setFieldErrors({ name: 'A template with this name already exists' })
        return
      }
      if (code === 'version_conflict') {
        setConflict(true)
        return
      }
      const fields = fieldErrorsFor(errorFields(error), TEMPLATE_FIELDS)
      if (Object.keys(fields).length > 0) {
        setFieldErrors(fields)
        return
      }
      toast.error('Could not save the template', { description: errorMessage(error) })
    }
    const input = { name: value.name.trim(), subject: value.subject, body: value.body }
    if (template) {
      update.mutate(
        { id: template.id, ...input, version: template.version },
        {
          onSuccess: (saved) => {
            toast.success(`Saved ${saved.name}`)
            onDone()
          },
          onError: failed,
        },
      )
      return
    }
    create.mutate(input, {
      onSuccess: (saved) => {
        toast.success(`Created ${saved.name}`)
        onDone()
      },
      onError: failed,
    })
  }

  const form = useTemplateForm(
    template
      ? { name: template.name, subject: template.subject, body: template.body }
      : EMPTY_TEMPLATE,
    save,
  )

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <ScrollArea className="min-h-0 flex-1">
        <FieldGroup className="gap-5 p-4">
          {conflict && (
            <Alert variant="destructive">
              <RefreshCwIcon />
              <AlertTitle>This template changed somewhere else</AlertTitle>
              <AlertDescription>
                Reload it to keep editing. Your unsaved edits here are discarded.
              </AlertDescription>
              <AlertAction>
                <Button type="button" size="xs" variant="outline" onClick={onReload}>
                  Reload
                </Button>
              </AlertAction>
            </Alert>
          )}
          <TemplateFields form={form} />
        </FieldGroup>
      </ScrollArea>
      <SheetFooter className="flex-row flex-wrap items-center border-t">
        {template && (
          <FieldDescription className="mr-auto text-xs">
            Edited {formatRelative(template.updated_at)} by {editorName(template)}
          </FieldDescription>
        )}
        <Button
          type="button"
          variant="outline"
          className={template ? '' : 'ml-auto'}
          onClick={onDone}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={pending || conflict}>
          {pending ? <Spinner /> : <SaveIcon />}
          {template ? 'Save' : 'Create template'}
        </Button>
      </SheetFooter>
    </form>
  )
}
