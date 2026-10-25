import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useCapability } from '@/apis/settings/hooks'
import { settingsKeys } from '@/apis/settings/keys'
import { usePrefetchNextPage } from '@/hooks/use-prefetch-next-page'
import { messageKeys } from './keys'
import { messagesService } from './service'
import type { TCancelInput, TMessage, TMessageParams, TMessageStatus, TSendInput } from './types'

const MESSAGES_STALE_TIME = 15_000
const COUNTS_POLL_MS = 60_000
const OUTBOX_POLL_MS = 10_000
const ACTIVE_MESSAGE_POLL_MS = 5000

export function isInFlight(status: TMessageStatus | undefined): boolean {
  return status === 'queued' || status === 'sending'
}

function fetchMessages(params: TMessageParams) {
  return messagesService.list(params).then((res) => res.data)
}

export function useMessages(params: TMessageParams) {
  const enabled = useCapability('mail')
  const query = useQuery({
    queryKey: messageKeys.list(params),
    queryFn: () => fetchMessages(params),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: MESSAGES_STALE_TIME,
    refetchInterval: (current) =>
      params.box === 'outbox' && (current.state.data?.data.length ?? 0) > 0
        ? OUTBOX_POLL_MS
        : false,
  })
  const pageKey = useCallback((page: number) => messageKeys.list({ ...params, page }), [params])
  const pageFn = useCallback((page: number) => fetchMessages({ ...params, page }), [params])
  usePrefetchNextPage({
    pagination: enabled ? query.data?.pagination : undefined,
    queryKey: pageKey,
    queryFn: pageFn,
    staleTime: MESSAGES_STALE_TIME,
  })
  return query
}

export function useMessage(id: string | null) {
  const mail = useCapability('mail')
  return useQuery({
    queryKey: messageKeys.detail(id ?? ''),
    queryFn: () => messagesService.get(id as string).then((res) => res.data),
    enabled: mail && id !== null,
    refetchInterval: (current) =>
      isInFlight(current.state.data?.status) ? ACTIVE_MESSAGE_POLL_MS : false,
  })
}

export function useMailCounts() {
  const enabled = useCapability('mail')
  return useQuery({
    queryKey: messageKeys.counts(),
    queryFn: () => messagesService.counts().then((res) => res.data),
    enabled,
    refetchInterval: COUNTS_POLL_MS,
  })
}

export function useRefreshMail() {
  const queryClient = useQueryClient()
  return useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: messageKeys.lists() }),
        queryClient.invalidateQueries({ queryKey: messageKeys.counts() }),
      ]),
    [queryClient],
  )
}

function useStoreMessage() {
  const queryClient = useQueryClient()
  const refresh = useRefreshMail()
  return useCallback(
    (message: TMessage, options: { quota?: boolean } = {}) => {
      queryClient.setQueryData(messageKeys.detail(message.id), message)
      return Promise.all([
        refresh(),
        options.quota ? queryClient.invalidateQueries({ queryKey: settingsKeys.all }) : null,
      ])
    },
    [queryClient, refresh],
  )
}

export function useSendMessage() {
  const store = useStoreMessage()
  return useMutation({
    mutationFn: ({ id, ...input }: TSendInput & { id: string }) =>
      messagesService.send(id, input).then((res) => res.data),
    onSuccess: (result) => store(result.message, { quota: true }),
  })
}

export function useCancelMessage() {
  const store = useStoreMessage()
  return useMutation({
    mutationFn: ({ id, ...input }: TCancelInput & { id: string }) =>
      messagesService.cancel(id, input).then((res) => res.data),
    onSuccess: (message) => store(message, { quota: true }),
  })
}

export function useRetryMessage() {
  const store = useStoreMessage()
  return useMutation({
    mutationFn: (id: string) => messagesService.retry(id).then((res) => res.data),
    onSuccess: (message) => store(message, { quota: true }),
  })
}

export function useDuplicateMessage() {
  const store = useStoreMessage()
  return useMutation({
    mutationFn: (id: string) => messagesService.duplicate(id).then((res) => res.data),
    onSuccess: (message) => store(message),
  })
}

export function useRemoveMessage() {
  const queryClient = useQueryClient()
  const refresh = useRefreshMail()
  return useMutation({
    mutationFn: (id: string) => messagesService.remove(id).then(() => id),
    onSuccess: (id) => {
      queryClient.removeQueries({ queryKey: messageKeys.detail(id) })
      return refresh()
    },
  })
}
