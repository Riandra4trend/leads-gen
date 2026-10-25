import type { TCampaignParams, TPreviewInput, TRecipientParams } from './types'

export const campaignKeys = {
  all: ['campaigns'] as const,
  lists: () => [...campaignKeys.all, 'list'] as const,
  list: (params: TCampaignParams) => [...campaignKeys.lists(), params] as const,
  details: () => [...campaignKeys.all, 'detail'] as const,
  detail: (id: string) => [...campaignKeys.details(), id] as const,
  recipients: (id: string) => [...campaignKeys.detail(id), 'recipients'] as const,
  recipientList: (id: string, params: TRecipientParams) =>
    [...campaignKeys.recipients(id), params] as const,
  previews: (id: string) => [...campaignKeys.detail(id), 'preview'] as const,
  preview: (id: string, input: TPreviewInput) => [...campaignKeys.previews(id), input] as const,
}
