import { useInfiniteQuery } from '@tanstack/react-query'
import { useCapability } from '@/apis/settings/hooks'
import { activityKeys } from './keys'
import { activityService } from './service'
import type { TActivity, TActivityParams, TActivityResponse } from './types'

const ACTIVITY_STALE_TIME = 30_000

export function flattenActivity(pages: readonly TActivityResponse[]): TActivity[] {
  const seen = new Set<number>()
  const items: TActivity[] = []
  for (const page of pages) {
    for (const item of page.data) {
      if (!seen.has(item.id)) {
        seen.add(item.id)
        items.push(item)
      }
    }
  }
  return items
}

export function useActivityFeed(params: TActivityParams) {
  const enabled = useCapability('activity')
  return useInfiniteQuery({
    queryKey: activityKeys.feed(params),
    queryFn: ({ pageParam }) =>
      activityService.list({ ...params, page: pageParam }).then((res) => res.data),
    initialPageParam: 1,
    getNextPageParam: (last) =>
      last.pagination.page < last.pagination.total_pages ? last.pagination.page + 1 : undefined,
    enabled,
    staleTime: ACTIVITY_STALE_TIME,
  })
}
