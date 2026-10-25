import { useQueryClient } from '@tanstack/react-query'
import { CalendarClockIcon, CircleAlertIcon, RefreshCwIcon, UserXIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useIdentities, type TIdentity } from '@/apis/identities'
import {
  messageKeys,
  messagesService,
  useMessage,
  useRemoveMessage,
  useSendMessage,
  type TMessage,
} from '@/apis/messages'
import { useCapability, useSettings, type TQuotaSummary } from '@/apis/settings'
import type { TTemplate } from '@/apis/templates'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage } from '@/libs/axios'
import { formatDateTime } from '@/libs/datetime'
import { bareAddress } from '@/libs/email-address'
import { fieldErrorsFor, toFieldErrors } from '@/libs/form'
import { AttachmentsField } from './attachments-field'
import { composeSchema, hasPlaceholders, MAX_SUBJECT_LENGTH } from './compose-schema'
import { FromField } from './from-field'
import { RecipientsInput } from './recipients-input'
import { ScheduleDialog } from './schedule-dialog'
import { SendActions } from './send-actions'
import { announceDispatch, sendErrorFrom, type TMailFolder, type TSendError } from './send-results'
import { TemplatePicker } from './template-picker'
import {
  composeDefaults,
  isBodyEmpty,
  signatureBlock,
  useComposeForm,
  type TComposeValues,
} from './use-compose-form'
import { useDraftAutosave, type TSavedDraft } from './use-draft-autosave'

const NO_IDENTITIES: TIdentity[] = []
const NO_DOMAINS: string[] = []
const FORM_FIELDS = [
  'from_address',
  'from_name',
  'to',
  'cc',
  'bcc',
  'subject',
  'body_text',
  'attachments',
] as const
const RECIPIENT_FIELDS = ['to', 'cc', 'bcc'] as const

type TComposeIntent = 'send' | 'schedule'

type TComposeSheetProps = {
  open: boolean
  draftId: string | null
  sendError: TSendError | null
  onClose: () => void
  onSend: (draft: TSavedDraft) => void
  onOpenFolder: (folder: TMailFolder) => void
}

function formFieldErrors(fields: Record<string, string>) {
  const renamed = Object.fromEntries(
    Object.entries(fields).map(([path, message]) => [
      path.replace(/^attachment_ids/, 'attachments'),
      message,
    ]),
  )
  return fieldErrorsFor(renamed, FORM_FIELDS)
}

function isComposeEmpty(values: TComposeValues, identities: TIdentity[]): boolean {
  return (
    values.to.length + values.cc.length + values.bcc.length === 0 &&
    values.subject.trim() === '' &&
    values.attachments.length === 0 &&
    isBodyEmpty(values.body_text, identities)
  )
}

function ComposeHeader({ title, description }: { title: string; description: string }) {
  return (
    <SheetHeader className="border-b">
      <SheetTitle>{title}</SheetTitle>
      <SheetDescription>{description}</SheetDescription>
    </SheetHeader>
  )
}

function ComposeLoading() {
  return (
    <>
      <ComposeHeader title="Draft" description="Loading the draft" />
      <FieldGroup className="gap-4 p-4">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-64 w-full" />
      </FieldGroup>
    </>
  )
}

function ComposeProblem({ title, description }: { title: string; description: string }) {
  return (
    <>
      <ComposeHeader title="Draft" description="This draft cannot be edited" />
      <FieldGroup className="p-4">
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{description}</AlertDescription>
        </Alert>
      </FieldGroup>
    </>
  )
}

export function ComposeSheet({
  open,
  draftId,
  sendError,
  onClose,
  onSend,
  onOpenFolder,
}: TComposeSheetProps) {
  const queryClient = useQueryClient()
  const [target, setTarget] = useState({ draftId, reload: 0 })
  const draft = useMessage(target.draftId)
  const identities = useIdentities()
  const { data: settings } = useSettings()
  const loadingDraft = target.draftId !== null && !(draft.data && draft.isFetchedAfterMount)

  const reload = async (id: string) => {
    try {
      await queryClient.fetchQuery({
        queryKey: messageKeys.detail(id),
        queryFn: () => messagesService.get(id).then((res) => res.data),
        staleTime: 0,
      })
      setTarget((current) => ({ draftId: id, reload: current.reload + 1 }))
    } catch (error) {
      toast.error('Could not reload the draft', { description: errorMessage(error) })
    }
  }

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        {draft.isError && !draft.data ? (
          <ComposeProblem
            title="Could not open this draft"
            description={errorMessage(draft.error)}
          />
        ) : loadingDraft || identities.isPending ? (
          <ComposeLoading />
        ) : (
          <ComposeBody
            key={`${target.draftId ?? 'new'}:${target.reload}`}
            draft={target.draftId !== null ? (draft.data ?? null) : null}
            identities={identities.data ?? NO_IDENTITIES}
            domains={settings?.sender_domains ?? NO_DOMAINS}
            quota={settings?.quota}
            initialError={target.reload === 0 ? sendError : null}
            onClose={onClose}
            onSend={onSend}
            onOpenFolder={onOpenFolder}
            onReload={(id) => void reload(id)}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

type TComposeFormProps = {
  draft: TMessage | null
  identities: TIdentity[]
  domains: string[]
  quota: TQuotaSummary | undefined
  initialError: TSendError | null
  onClose: () => void
  onSend: (draft: TSavedDraft) => void
  onOpenFolder: (folder: TMailFolder) => void
  onReload: (id: string) => void
}

function ComposeBody({ draft, ...props }: TComposeFormProps) {
  const [opened] = useState(draft)
  if (opened && opened.status !== 'draft') {
    return (
      <ComposeProblem
        title="This message is no longer a draft"
        description="It was sent, scheduled or canceled in another tab. Open it from Sent or Scheduled instead."
      />
    )
  }
  return <ComposeForm draft={opened} {...props} />
}

function ComposeForm({
  draft,
  identities,
  domains,
  quota,
  initialError,
  onClose,
  onSend,
  onOpenFolder,
  onReload,
}: TComposeFormProps) {
  const templatesEnabled = useCapability('templates')
  const schedule = useSendMessage()
  const remove = useRemoveMessage()
  const [defaults] = useState(() => composeDefaults(draft, identities))
  const schema = useMemo(() => composeSchema(domains), [domains])
  const form = useComposeForm(defaults, schema)
  const autosave = useDraftAutosave(form, draft)
  const [sendError, setSendError] = useState<TSendError | null>(initialError)
  const [showCc, setShowCc] = useState(defaults.cc.length > 0)
  const [showBcc, setShowBcc] = useState(defaults.bcc.length > 0)
  const [placeholderIntent, setPlaceholderIntent] = useState<TComposeIntent | null>(null)
  const [pendingTemplate, setPendingTemplate] = useState<TTemplate | null>(null)
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    if (initialError?.kind === 'fields') {
      form.setErrorMap({ onSubmit: { fields: formFieldErrors(initialError.fields) } })
    }
  }, [form, initialError])

  const title = draft?.kind === 'reply' ? 'Reply' : draft ? 'Draft' : 'New message'
  const blocker = sendError?.kind === 'not_configured' ? sendError.message : null

  const showSendError = (error: TSendError) => {
    setSendError(error)
    if (error.kind === 'fields') {
      form.setErrorMap({ onSubmit: { fields: formFieldErrors(error.fields) } })
    }
  }

  const saveNow = async (): Promise<TSavedDraft | null> => {
    try {
      return await autosave.flush()
    } catch (error) {
      toast.error('Could not save the draft', { description: errorMessage(error) })
      return null
    }
  }

  const proceed = async (intent: TComposeIntent) => {
    if (intent === 'schedule') {
      setScheduleOpen(true)
      return
    }
    setSending(true)
    const saved = await saveNow()
    setSending(false)
    if (saved) {
      onSend(saved)
      onClose()
    }
  }

  const submit = async (intent: TComposeIntent) => {
    await form.handleSubmit()
    if (!form.state.isSubmitSuccessful) {
      return
    }
    const values = form.state.values
    if (hasPlaceholders(values.subject, values.body_text)) {
      setPlaceholderIntent(intent)
      return
    }
    await proceed(intent)
  }

  const scheduleAt = async (scheduledAt: string) => {
    const saved = await saveNow()
    if (!saved) {
      return
    }
    try {
      const result = await schedule.mutateAsync({
        id: saved.id,
        version: saved.version,
        scheduled_at: scheduledAt,
      })
      announceDispatch(result, onOpenFolder)
      setScheduleOpen(false)
      onClose()
    } catch (error) {
      setScheduleOpen(false)
      showSendError(sendErrorFrom(error))
    }
  }

  const discard = async () => {
    setDiscardOpen(false)
    const id = await autosave.abandon()
    onClose()
    if (id) {
      remove.mutateAsync(id).then(
        () => toast('Draft discarded'),
        (error: unknown) =>
          toast.error('Could not discard the draft', { description: errorMessage(error) }),
      )
    }
  }

  const requestDiscard = () => {
    if (autosave.draftId() === null && isComposeEmpty(form.state.values, identities)) {
      void discard()
      return
    }
    setDiscardOpen(true)
  }

  const removeSuppressed = (addresses: string[]) => {
    const blocked = new Set(addresses.map((address) => address.toLowerCase()))
    for (const name of RECIPIENT_FIELDS) {
      form.setFieldValue(name, (entries) =>
        entries.filter((entry) => !blocked.has(bareAddress(entry) ?? entry.trim().toLowerCase())),
      )
    }
    setSendError(null)
  }

  const applyTemplate = (template: TTemplate, replaceBody: boolean) => {
    if (!form.getFieldValue('subject').trim()) {
      form.setFieldValue('subject', template.subject)
    }
    if (replaceBody) {
      const identity = identities.find(
        (item) => item.address === form.getFieldValue('from_address'),
      )
      form.setFieldValue('body_text', `${template.body}${signatureBlock(identity)}`)
    }
  }

  const pickTemplate = (template: TTemplate) => {
    if (isBodyEmpty(form.getFieldValue('body_text'), identities)) {
      applyTemplate(template, true)
      return
    }
    applyTemplate(template, false)
    setPendingTemplate(template)
  }

  const reloadDraft = () => {
    const id = autosave.draftId()
    if (id) {
      onReload(id)
    }
  }

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => event.preventDefault()}>
      <ComposeHeader title={title} description="Saved automatically as a draft. Plain text only." />
      <ScrollArea className="min-h-0 flex-1">
        <FieldGroup className="gap-4 p-4">
          {(autosave.status === 'conflict' || sendError?.kind === 'conflict') && (
            <Alert variant="destructive">
              <RefreshCwIcon />
              <AlertTitle>This draft changed in another tab</AlertTitle>
              <AlertDescription>
                Reload it to keep editing. Your recent edits here are not saved.
              </AlertDescription>
              <AlertAction>
                <Button type="button" size="xs" variant="outline" onClick={reloadDraft}>
                  Reload
                </Button>
              </AlertAction>
            </Alert>
          )}
          {sendError?.kind === 'suppressed' && (
            <Alert variant="destructive">
              <UserXIcon />
              <AlertTitle>Some recipients are on the suppression list</AlertTitle>
              <AlertDescription>
                {sendError.addresses.join(', ') || sendError.message}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => removeSuppressed(sendError.addresses)}
                >
                  Remove them
                </Button>
              </AlertAction>
            </Alert>
          )}
          {sendError?.kind === 'daily_cap' && (
            <Alert>
              <CalendarClockIcon />
              <AlertTitle>Daily cap reached</AlertTitle>
              <AlertDescription>{sendError.message}</AlertDescription>
              {sendError.resetsAt && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="col-start-2 mt-2 w-fit"
                  disabled={schedule.isPending}
                  onClick={() => sendError.resetsAt && void scheduleAt(sendError.resetsAt)}
                >
                  Schedule for {formatDateTime(sendError.resetsAt)}
                </Button>
              )}
            </Alert>
          )}
          {(sendError?.kind === 'other' ||
            (sendError?.kind === 'fields' &&
              Object.keys(formFieldErrors(sendError.fields)).length === 0)) && (
            <Alert variant="destructive">
              <CircleAlertIcon />
              <AlertTitle>Could not send</AlertTitle>
              <AlertDescription>{sendError.message}</AlertDescription>
            </Alert>
          )}
          <FromField form={form} identities={identities} domains={domains} />
          <form.Field name="to">
            {(field) => (
              <RecipientsInput
                id="compose-to"
                label="To"
                value={field.state.value}
                onChange={field.handleChange}
                errors={toFieldErrors(field.state.meta.errors)}
                autoFocus={defaults.to.length === 0}
                action={
                  <Field orientation="horizontal" className="w-auto gap-1">
                    {!showCc && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground"
                        onClick={() => setShowCc(true)}
                      >
                        Cc
                      </Button>
                    )}
                    {!showBcc && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground"
                        onClick={() => setShowBcc(true)}
                      >
                        Bcc
                      </Button>
                    )}
                  </Field>
                }
              />
            )}
          </form.Field>
          {showCc && (
            <form.Field name="cc">
              {(field) => (
                <RecipientsInput
                  id="compose-cc"
                  label="Cc"
                  value={field.state.value}
                  onChange={field.handleChange}
                  errors={toFieldErrors(field.state.meta.errors)}
                />
              )}
            </form.Field>
          )}
          {showBcc && (
            <form.Field name="bcc">
              {(field) => (
                <RecipientsInput
                  id="compose-bcc"
                  label="Bcc"
                  value={field.state.value}
                  onChange={field.handleChange}
                  errors={toFieldErrors(field.state.meta.errors)}
                />
              )}
            </form.Field>
          )}
          <form.Field name="subject">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <Field orientation="horizontal" className="justify-between gap-2">
                  <FieldLabel htmlFor="compose-subject">Subject</FieldLabel>
                  {templatesEnabled && <TemplatePicker onPick={pickTemplate} />}
                </Field>
                <Input
                  id="compose-subject"
                  maxLength={MAX_SUBJECT_LENGTH}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Field name="body_text">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="compose-body">Message</FieldLabel>
                <Textarea
                  id="compose-body"
                  rows={14}
                  className="font-mono text-xs leading-relaxed"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                      event.preventDefault()
                      void submit('send')
                    }
                  }}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <AttachmentsField form={form} />
        </FieldGroup>
      </ScrollArea>
      <SendActions
        status={autosave.status}
        quota={quota}
        blocker={blocker}
        sending={sending}
        scheduling={schedule.isPending}
        onDiscard={requestDiscard}
        onSchedule={() => void submit('schedule')}
        onSend={() => void submit('send')}
      />
      <ScheduleDialog
        open={scheduleOpen}
        onOpenChange={setScheduleOpen}
        pending={schedule.isPending}
        onSchedule={(scheduledAt) => void scheduleAt(scheduledAt)}
      />
      <ConfirmDialog
        open={placeholderIntent !== null}
        onOpenChange={(next) => !next && setPlaceholderIntent(null)}
        title="Send with unfilled placeholders?"
        description="The subject or message still contains {{placeholders}}. Recipients will see them as typed."
        confirmLabel={placeholderIntent === 'schedule' ? 'Schedule anyway' : 'Send anyway'}
        onConfirm={() => {
          const intent = placeholderIntent
          setPlaceholderIntent(null)
          if (intent) {
            void proceed(intent)
          }
        }}
      />
      <ConfirmDialog
        open={pendingTemplate !== null}
        onOpenChange={(next) => !next && setPendingTemplate(null)}
        title="Replace the message?"
        description={`The body is replaced with the "${pendingTemplate?.name ?? ''}" template.`}
        confirmLabel="Replace"
        onConfirm={() => {
          if (pendingTemplate) {
            applyTemplate(pendingTemplate, true)
          }
          setPendingTemplate(null)
        }}
      />
      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="Discard this draft?"
        description="The draft and its attachment links are deleted. This cannot be undone."
        confirmLabel="Discard"
        destructive
        onConfirm={() => void discard()}
      />
    </form>
  )
}
