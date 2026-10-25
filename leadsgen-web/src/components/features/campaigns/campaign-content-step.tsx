import { ArrowRightIcon, RefreshCwIcon, SaveIcon } from 'lucide-react'
import { useState } from 'react'
import type { TCampaign } from '@/apis/campaigns'
import type { TIdentity } from '@/apis/identities'
import { useCapability } from '@/apis/settings'
import type { TTemplate } from '@/apis/templates'
import { TemplatePicker } from '@/components/features/mail/compose/template-picker'
import { AttachmentPicker } from '@/components/features/shared/attachment-picker'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { PlaceholderProblems } from '@/components/features/shared/placeholder-problems'
import { usePlaceholderTargets, VariableChips } from '@/components/features/shared/variable-chips'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSeparator,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { toFieldErrors } from '@/libs/form'
import {
  CAMPAIGN_ATTACHMENT_LIMITS,
  hourlyLabel,
  MAX_CAMPAIGN_NAME,
  MAX_OPT_OUT_TEXT,
  MAX_SUBJECT_TEMPLATE,
  sameContentValues,
  THROTTLE_OPTIONS,
  throttleLabel,
  type TCampaignContent,
} from './campaign-builder'
import { CampaignSenderField } from './campaign-sender-field'
import { availableVariables, BUILT_IN_VARIABLES } from './campaign-variables'
import type { TCampaignContentFormApi } from './use-campaign-content-form'

const BUILT_INS: ReadonlySet<string> = new Set(BUILT_IN_VARIABLES)

type TCampaignContentStepProps = {
  campaign: TCampaign
  form: TCampaignContentFormApi
  saved: TCampaignContent
  identities: TIdentity[]
  domains: string[]
  saving: boolean
  conflict: boolean
  onReload: () => void
  onSave: () => void
  onContinue: () => void
}

export function CampaignContentStep({
  campaign,
  form,
  saved,
  identities,
  domains,
  saving,
  conflict,
  onReload,
  onSave,
  onContinue,
}: TCampaignContentStepProps) {
  const templatesEnabled = useCapability('templates')
  const targets = usePlaceholderTargets()
  const [pendingTemplate, setPendingTemplate] = useState<TTemplate | null>(null)

  const applyTemplate = (template: TTemplate) => {
    form.setFieldValue('subject_template', template.subject)
    form.setFieldValue('body_template', template.body)
  }

  const pickTemplate = (template: TTemplate) => {
    const subject = form.getFieldValue('subject_template')
    const body = form.getFieldValue('body_template')
    if (subject.trim() === '' && body.trim() === '') {
      applyTemplate(template)
      return
    }
    setPendingTemplate(template)
  }

  const insertVariable = (name: string) =>
    targets.insert(
      name,
      {
        subject: form.getFieldValue('subject_template'),
        body: form.getFieldValue('body_template'),
      },
      (field, text) =>
        form.setFieldValue(field === 'subject' ? 'subject_template' : 'body_template', text),
    )

  return (
    <Card className={cn(PAGE_GUTTER, 'mb-6 gap-0 py-0')}>
      <CardHeader className="border-b py-4">
        <CardTitle>Message</CardTitle>
        <CardDescription>
          Plain text. Placeholders such as {'{{first_name}}'} are filled in for each recipient.
        </CardDescription>
        {templatesEnabled && (
          <CardAction>
            <TemplatePicker onPick={pickTemplate} />
          </CardAction>
        )}
      </CardHeader>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          onSave()
        }}
      >
        <CardContent className="py-4">
          <FieldGroup className="gap-5">
            {conflict && (
              <Alert variant="destructive">
                <RefreshCwIcon />
                <AlertTitle>This campaign changed somewhere else</AlertTitle>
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
            <FieldGroup className="grid gap-4 md:grid-cols-2">
              <form.Field name="name">
                {(field) => (
                  <Field data-invalid={field.state.meta.errors.length > 0}>
                    <FieldLabel htmlFor="campaign-name">Name</FieldLabel>
                    <Input
                      id="campaign-name"
                      maxLength={MAX_CAMPAIGN_NAME}
                      value={field.state.value}
                      onChange={(event) => field.handleChange(event.target.value)}
                      aria-invalid={field.state.meta.errors.length > 0}
                    />
                    <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                  </Field>
                )}
              </form.Field>
              <form.Field name="from_address">
                {(field) => (
                  <form.Field name="from_name">
                    {(nameField) => (
                      <CampaignSenderField
                        id="campaign-from"
                        address={field.state.value}
                        name={nameField.state.value}
                        identities={identities}
                        domains={domains}
                        errors={toFieldErrors(field.state.meta.errors)}
                        onChange={(address, name) => {
                          field.handleChange(address)
                          nameField.handleChange(name)
                        }}
                      />
                    )}
                  </form.Field>
                )}
              </form.Field>
            </FieldGroup>
            <form.Field name="reply_to">
              {(field) => (
                <Field data-invalid={field.state.meta.errors.length > 0}>
                  <FieldLabel htmlFor="campaign-reply-to">Reply-To (optional)</FieldLabel>
                  <Input
                    id="campaign-reply-to"
                    type="email"
                    className="font-mono"
                    placeholder="Replies go to the sender when empty"
                    value={field.state.value}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={field.state.meta.errors.length > 0}
                  />
                  <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                </Field>
              )}
            </form.Field>
            <form.Field name="subject_template">
              {(field) => (
                <Field data-invalid={field.state.meta.errors.length > 0}>
                  <FieldLabel htmlFor="campaign-subject">Subject</FieldLabel>
                  <Input
                    id="campaign-subject"
                    ref={targets.subjectRef}
                    maxLength={MAX_SUBJECT_TEMPLATE}
                    placeholder="Quick question, {{first_name}}"
                    value={field.state.value}
                    onFocus={targets.focusSubject}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={field.state.meta.errors.length > 0}
                  />
                  <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                </Field>
              )}
            </form.Field>
            <form.Subscribe
              selector={(state) =>
                [state.values.subject_template, state.values.body_template] as const
              }
            >
              {([subject, body]) => (
                <Field>
                  <FieldLabel>Variables</FieldLabel>
                  <VariableChips
                    variables={availableVariables(campaign.variables, subject, body)}
                    muted={BUILT_INS}
                    onInsert={insertVariable}
                  />
                  <FieldDescription>
                    Click to insert at the cursor. Grey ones exist for every recipient; the others
                    come from your recipient list.
                  </FieldDescription>
                </Field>
              )}
            </form.Subscribe>
            <form.Field name="body_template">
              {(field) => (
                <Field data-invalid={field.state.meta.errors.length > 0}>
                  <FieldLabel htmlFor="campaign-body">Message</FieldLabel>
                  <Textarea
                    id="campaign-body"
                    ref={targets.bodyRef}
                    rows={14}
                    className="font-mono text-xs leading-relaxed"
                    placeholder={'Hi {{first_name}},\n\n'}
                    value={field.state.value}
                    onFocus={targets.focusBody}
                    onChange={(event) => field.handleChange(event.target.value)}
                    aria-invalid={field.state.meta.errors.length > 0}
                  />
                  <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                </Field>
              )}
            </form.Field>
            <form.Subscribe
              selector={(state) =>
                [state.values.subject_template, state.values.body_template] as const
              }
            >
              {([subject, body]) => <PlaceholderProblems texts={[subject, body]} />}
            </form.Subscribe>
            <form.Field name="attachments">
              {(field) => (
                <AttachmentPicker
                  id="campaign-attachments"
                  value={field.state.value}
                  onAdd={(attachment) =>
                    form.setFieldValue('attachments', (current) => [...current, attachment])
                  }
                  onRemove={(id) =>
                    form.setFieldValue('attachments', (current) =>
                      current.filter((file) => file.id !== id),
                    )
                  }
                  limits={CAMPAIGN_ATTACHMENT_LIMITS}
                  hint="Or drop files here. Up to 3 files and 10 MB in total, sent to every recipient."
                  errors={toFieldErrors(field.state.meta.errors)}
                />
              )}
            </form.Field>
            <FieldSeparator />
            <FieldGroup className="grid gap-4 md:grid-cols-2">
              <form.Field name="throttle_per_minute">
                {(field) => (
                  <Field>
                    <FieldLabel htmlFor="campaign-throttle">Sending pace</FieldLabel>
                    <Select
                      value={String(field.state.value)}
                      onValueChange={(value) => field.handleChange(Number(value))}
                    >
                      <SelectTrigger id="campaign-throttle" className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {THROTTLE_OPTIONS.map((perMinute) => (
                          <SelectItem key={perMinute} value={String(perMinute)}>
                            {throttleLabel(perMinute)} ({hourlyLabel(perMinute)})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldDescription>
                      Sending stops at the daily cap and continues the next day.
                    </FieldDescription>
                  </Field>
                )}
              </form.Field>
              <form.Field name="include_opt_out">
                {(field) => (
                  <Field orientation="horizontal" className="items-start">
                    <Switch
                      id="campaign-opt-out"
                      checked={field.state.value}
                      onCheckedChange={field.handleChange}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor="campaign-opt-out">Add an opt-out line</FieldLabel>
                      <FieldDescription>
                        Added after a "--" line at the end of every message.
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                )}
              </form.Field>
            </FieldGroup>
            <form.Subscribe selector={(state) => state.values.include_opt_out}>
              {(includeOptOut) =>
                includeOptOut && (
                  <form.Field name="opt_out_text">
                    {(field) => (
                      <Field data-invalid={field.state.meta.errors.length > 0}>
                        <FieldLabel htmlFor="campaign-opt-out-text">Opt-out line</FieldLabel>
                        <Textarea
                          id="campaign-opt-out-text"
                          rows={2}
                          maxLength={MAX_OPT_OUT_TEXT}
                          value={field.state.value}
                          onChange={(event) => field.handleChange(event.target.value)}
                          aria-invalid={field.state.meta.errors.length > 0}
                        />
                        <FieldError errors={toFieldErrors(field.state.meta.errors)} />
                      </Field>
                    )}
                  </form.Field>
                )
              }
            </form.Subscribe>
          </FieldGroup>
        </CardContent>
        <CardFooter className="flex-wrap justify-end gap-2 border-t">
          <form.Subscribe selector={(state) => state.values}>
            {(values) => (
              <FieldDescription className="mr-auto text-xs">
                {sameContentValues(values, saved) ? 'All changes saved' : 'Unsaved changes'}
              </FieldDescription>
            )}
          </form.Subscribe>
          <Button type="submit" variant="outline" disabled={saving || conflict}>
            {saving ? <Spinner /> : <SaveIcon />}
            Save
          </Button>
          <Button type="button" disabled={saving || conflict} onClick={onContinue}>
            Next: recipients
            <ArrowRightIcon />
          </Button>
        </CardFooter>
      </form>
      <ConfirmDialog
        open={pendingTemplate !== null}
        onOpenChange={(open) => !open && setPendingTemplate(null)}
        title="Replace the subject and message?"
        description={`They are replaced with the "${pendingTemplate?.name ?? ''}" template.`}
        confirmLabel="Replace"
        onConfirm={() => {
          if (pendingTemplate) {
            applyTemplate(pendingTemplate)
          }
          setPendingTemplate(null)
        }}
      />
    </Card>
  )
}
