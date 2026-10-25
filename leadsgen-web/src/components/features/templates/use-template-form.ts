import { useForm } from '@tanstack/react-form'
import { templateSchema, type TTemplateDraft } from './template-schema'

export type TTemplateFieldErrors = Partial<Record<keyof TTemplateDraft, string>>

export function useTemplateForm(
  defaultValues: TTemplateDraft,
  onSubmit: (value: TTemplateDraft, setFieldErrors: (fields: TTemplateFieldErrors) => void) => void,
) {
  return useForm({
    defaultValues,
    validators: { onSubmit: templateSchema },
    onSubmit: ({ value, formApi }) =>
      onSubmit(value, (fields) => formApi.setErrorMap({ onSubmit: { fields } })),
  })
}

export type TTemplateFormApi = ReturnType<typeof useTemplateForm>
