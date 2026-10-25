import type { TInboxParams } from './types'

export const inboxKeys = {
  all: ['inbox'] as const,
  lists: () => [...inboxKeys.all, 'list'] as const,
  list: (params: TInboxParams) => [...inboxKeys.lists(), params] as const,
  details: () => [...inboxKeys.all, 'detail'] as const,
  detail: (id: string) => [...inboxKeys.details(), id] as const,
  inlineImages: (id: string) => [...inboxKeys.detail(id), 'inline-images'] as const,
}
