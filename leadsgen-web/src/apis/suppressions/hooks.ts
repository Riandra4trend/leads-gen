import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useCapability } from '@/apis/settings/hooks'
import { usePrefetchNextPage } from '@/hooks/use-prefetch-next-page'
import { suppressionKeys } from './keys'
import { suppressionsService } from './service'
import type { TSuppressionInput, TSuppressionParams } from './types'

const SUPPRESSIONS_STALE_TIME = 30_000

function fetchSuppressions(params: TSuppressionParams) {
  return suppressionsService.list(params).then((res) => res.data)
}

export function useSuppressions(params: TSuppressionParams) {
  const enabled = useCapability('suppressions')
  const query = useQuery({
    queryKey: suppressionKeys.list(params),
    queryFn: () => fetchSuppressions(params),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: SUPPRESSIONS_STALE_TIME,
  })
  const pageKey = useCallback((page: number) => suppressionKeys.list({ ...params, page }), [params])
  const pageFn = useCallback((page: number) => fetchSuppressions({ ...params, page }), [params])
  usePrefetchNextPage({
    pagination: enabled ? query.data?.pagination : undefined,
    queryKey: pageKey,
    queryFn: pageFn,
    staleTime: SUPPRESSIONS_STALE_TIME,
  })
  return query
}

function useInvalidateSuppressions() {
  const queryClient = useQueryClient()
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: suppressionKeys.all }),
    [queryClient],
  )
}

export function useAddSuppression() {
  const invalidate = useInvalidateSuppressions()
  return useMutation({
    mutationFn: (input: TSuppressionInput) =>
      suppressionsService.add(input).then((res) => res.data),
    onSuccess: invalidate,
  })
}

export function useRemoveSuppression() {
  const invalidate = useInvalidateSuppressions()
  return useMutation({
    mutationFn: (address: string) => suppressionsService.remove(address).then(() => address),
    onSuccess: invalidate,
  })
}
