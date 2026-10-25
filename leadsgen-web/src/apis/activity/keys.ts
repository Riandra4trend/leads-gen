import type { TActivityParams } from './types'

export const activityKeys = {
  all: ['activity'] as const,
  feeds: () => [...activityKeys.all, 'feed'] as const,
  feed: (params: TActivityParams) => [...activityKeys.feeds(), params] as const,
}
