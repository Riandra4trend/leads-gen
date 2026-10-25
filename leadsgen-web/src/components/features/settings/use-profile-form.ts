import { useForm } from '@tanstack/react-form'
import type { profileSchema, TProfileForm } from './profile-schema'

export function useProfileForm(
  defaultValues: TProfileForm,
  schema: ReturnType<typeof profileSchema>,
) {
  return useForm({
    defaultValues,
    validators: { onSubmit: schema },
  })
}

export type TProfileFormApi = ReturnType<typeof useProfileForm>
