import { useForm } from '@tanstack/react-form'
import type { campaignContentSchema, TCampaignContent } from './campaign-builder'

export function useCampaignContentForm(
  defaultValues: TCampaignContent,
  schema: ReturnType<typeof campaignContentSchema>,
) {
  return useForm({
    defaultValues,
    validators: { onSubmit: schema },
  })
}

export type TCampaignContentFormApi = ReturnType<typeof useCampaignContentForm>
