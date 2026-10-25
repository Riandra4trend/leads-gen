import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { messageKeys } from '@/apis/messages/keys'
import { useCapability } from '@/apis/settings/hooks'
import { usePrefetchNextPage } from '@/hooks/use-prefetch-next-page'
import { inboxKeys } from './keys'
import { inboxService } from './service'
import type { TInbound, TInboundUpdate, TInboxParams, TReplyMode } from './types'

const INBOX_STALE_TIME = 15_000
const INBOX_POLL_MS = 60_000

function fetchInbox(params: TInboxParams) {
  return inboxService.list(params).then((res) => res.data)
}

export function useInbox(params: TInboxParams) {
  const enabled = useCapability('inbox')
  const query = useQuery({
    queryKey: inboxKeys.list(params),
    queryFn: () => fetchInbox(params),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: INBOX_STALE_TIME,
    refetchInterval: INBOX_POLL_MS,
  })
  const pageKey = useCallback((page: number) => inboxKeys.list({ ...params, page }), [params])
  const pageFn = useCallback((page: number) => fetchInbox({ ...params, page }), [params])
  usePrefetchNextPage({
    pagination: enabled ? query.data?.pagination : undefined,
    queryKey: pageKey,
    queryFn: pageFn,
    staleTime: INBOX_STALE_TIME,
  })
  return query
}

export function useInbound(id: string | null) {
  const inbox = useCapability('inbox')
  return useQuery({
    queryKey: inboxKeys.detail(id ?? ''),
    queryFn: () => inboxService.get(id as string).then((res) => res.data),
    enabled: inbox && id !== null,
  })
}

function useApplyInboundUpdate() {
  const queryClient = useQueryClient()
  return useCallback(
    (id: string, input: TInboundUpdate) => {
      queryClient.setQueryData<TInbound>(inboxKeys.detail(id), (current) =>
        current
          ? {
              ...current,
              is_read: input.is_read ?? current.is_read,
              archived: input.archived ?? current.archived,
            }
          : current,
      )
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: inboxKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: messageKeys.counts() }),
      ])
    },
    [queryClient],
  )
}

export function useUpdateInbound() {
  const apply = useApplyInboundUpdate()
  return useMutation({
    mutationFn: ({ id, ...input }: TInboundUpdate & { id: string }) =>
      inboxService.update(id, input).then((res) => res.data),
    onSuccess: (summary) =>
      apply(summary.id, { is_read: summary.is_read, archived: summary.archived }),
  })
}

export function useMarkRead() {
  const apply = useApplyInboundUpdate()
  return useMutation({
    mutationFn: (id: string) => inboxService.update(id, { is_read: true }).then((res) => res.data),
    onSuccess: (summary) => apply(summary.id, { is_read: true }),
  })
}

export function useReply() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ id, mode }: { id: string; mode: TReplyMode }) =>
      inboxService.reply(id, mode).then((res) => res.data),
    onSuccess: (draft) => {
      queryClient.setQueryData(messageKeys.detail(draft.id), draft)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: messageKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: messageKeys.counts() }),
      ])
    },
  })
}
