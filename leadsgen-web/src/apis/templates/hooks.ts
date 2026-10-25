import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useCapability } from '@/apis/settings/hooks'
import { usePrefetchNextPage } from '@/hooks/use-prefetch-next-page'
import { templateKeys } from './keys'
import { templatesService } from './service'
import type { TTemplateInput, TTemplateParams, TTemplateUpdate } from './types'

const TEMPLATES_STALE_TIME = 30_000

function fetchTemplates(params: TTemplateParams) {
  return templatesService.list(params).then((res) => res.data)
}

export function useTemplates(params: TTemplateParams) {
  const enabled = useCapability('templates')
  const query = useQuery({
    queryKey: templateKeys.list(params),
    queryFn: () => fetchTemplates(params),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: TEMPLATES_STALE_TIME,
  })
  const pageKey = useCallback((page: number) => templateKeys.list({ ...params, page }), [params])
  const pageFn = useCallback((page: number) => fetchTemplates({ ...params, page }), [params])
  usePrefetchNextPage({
    pagination: enabled ? query.data?.pagination : undefined,
    queryKey: pageKey,
    queryFn: pageFn,
    staleTime: TEMPLATES_STALE_TIME,
  })
  return query
}

export function useTemplate(id: string | null) {
  const templates = useCapability('templates')
  return useQuery({
    queryKey: templateKeys.detail(id ?? ''),
    queryFn: () => templatesService.get(id as string).then((res) => res.data),
    enabled: templates && id !== null,
  })
}

function useInvalidateTemplates() {
  const queryClient = useQueryClient()
  return useCallback(
    () => queryClient.invalidateQueries({ queryKey: templateKeys.all }),
    [queryClient],
  )
}

export function useCreateTemplate() {
  const invalidate = useInvalidateTemplates()
  return useMutation({
    mutationFn: (input: TTemplateInput) => templatesService.create(input).then((res) => res.data),
    onSuccess: invalidate,
  })
}

export function useUpdateTemplate() {
  const invalidate = useInvalidateTemplates()
  return useMutation({
    mutationFn: ({ id, ...input }: TTemplateUpdate & { id: string }) =>
      templatesService.update(id, input).then((res) => res.data),
    onSuccess: invalidate,
  })
}

export function useRemoveTemplate() {
  const invalidate = useInvalidateTemplates()
  return useMutation({
    mutationFn: (id: string) => templatesService.remove(id).then(() => id),
    onSuccess: invalidate,
  })
}
