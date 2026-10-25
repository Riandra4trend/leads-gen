import { BUILT_IN_VARIABLES } from '@/components/features/campaigns/campaign-variables'
import { PlaceholderProblems } from '@/components/features/shared/placeholder-problems'
import { usePlaceholderTargets, VariableChips } from '@/components/features/shared/variable-chips'
import { Badge } from '@/components/ui/badge'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { toFieldErrors } from '@/libs/form'
import { placeholdersIn, placeholderToken } from '@/libs/placeholders'
import { MAX_TEMPLATE_NAME, MAX_TEMPLATE_SUBJECT } from './template-schema'
import type { TTemplateFormApi } from './use-template-form'

export function TemplateFields({ form }: { form: TTemplateFormApi }) {
  const targets = usePlaceholderTargets()

  const insertVariable = (name: string) =>
    targets.insert(
      name,
      { subject: form.getFieldValue('subject'), body: form.getFieldValue('body') },
      (field, text) => form.setFieldValue(field, text),
    )

  return (
    <>
      <form.Field name="name">
        {(field) => (
          <Field data-invalid={field.state.meta.errors.length > 0}>
            <FieldLabel htmlFor="template-name">Name</FieldLabel>
            <Input
              id="template-name"
              autoFocus
              maxLength={MAX_TEMPLATE_NAME}
              placeholder="Follow up after a demo"
              value={field.state.value}
              onChange={(event) => field.handleChange(event.target.value)}
              aria-invalid={field.state.meta.errors.length > 0}
            />
            <FieldError errors={toFieldErrors(field.state.meta.errors)} />
          </Field>
        )}
      </form.Field>
      <form.Field name="subject">
        {(field) => (
          <Field data-invalid={field.state.meta.errors.length > 0}>
            <FieldLabel htmlFor="template-subject">Subject</FieldLabel>
            <Input
              id="template-subject"
              ref={targets.subjectRef}
              maxLength={MAX_TEMPLATE_SUBJECT}
              value={field.state.value}
              onFocus={targets.focusSubject}
              onChange={(event) => field.handleChange(event.target.value)}
              aria-invalid={field.state.meta.errors.length > 0}
            />
            <FieldError errors={toFieldErrors(field.state.meta.errors)} />
          </Field>
        )}
      </form.Field>
      <Field>
        <FieldLabel>Insert a variable</FieldLabel>
        <VariableChips variables={BUILT_IN_VARIABLES} onInsert={insertVariable} />
        <FieldDescription>
          Campaigns fill these in for each recipient, together with columns from your recipient list
          such as {'{{company}}'}. Compose sends the text as written.
        </FieldDescription>
      </Field>
      <form.Field name="body">
        {(field) => (
          <Field data-invalid={field.state.meta.errors.length > 0}>
            <FieldLabel htmlFor="template-body">Message</FieldLabel>
            <Textarea
              id="template-body"
              ref={targets.bodyRef}
              rows={14}
              className="min-h-64 font-mono text-xs leading-relaxed"
              value={field.state.value}
              onFocus={targets.focusBody}
              onChange={(event) => field.handleChange(event.target.value)}
              aria-invalid={field.state.meta.errors.length > 0}
            />
            <FieldError errors={toFieldErrors(field.state.meta.errors)} />
          </Field>
        )}
      </form.Field>
      <form.Subscribe selector={(state) => [state.values.subject, state.values.body] as const}>
        {([subject, body]) => {
          const variables = placeholdersIn(subject, body)
          return (
            <>
              <Field>
                <FieldLabel>Variables used</FieldLabel>
                {variables.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {variables.map((name) => (
                      <Badge key={name} variant="secondary" className="font-mono">
                        {placeholderToken(name)}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <FieldDescription>None yet.</FieldDescription>
                )}
              </Field>
              <PlaceholderProblems texts={[subject, body]} />
            </>
          )
        }}
      </form.Subscribe>
    </>
  )
}
