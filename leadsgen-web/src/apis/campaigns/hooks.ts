import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { messageKeys } from '@/apis/messages/keys'
import { useCapability } from '@/apis/settings/hooks'
import { settingsKeys } from '@/apis/settings/keys'
import { usePrefetchNextPage } from '@/hooks/use-prefetch-next-page'
import { campaignKeys } from './keys'
import { campaignsService } from './service'
import type {
  TCampaign,
  TCampaignInput,
  TCampaignParams,
  TCampaignStatus,
  TCampaignTestInput,
  TCampaignUpdate,
  TLaunchInput,
  TPreviewInput,
  TRecipientParams,
  TRecipientUpload,
  TResumeInput,
} from './types'

const CAMPAIGNS_STALE_TIME = 15_000
const LIVE_POLL_MS = 10_000

export function isLiveCampaign(status: TCampaignStatus | undefined): boolean {
  return status === 'running' || status === 'scheduled'
}

function fetchCampaigns(params: TCampaignParams) {
  return campaignsService.list(params).then((res) => res.data)
}

export function useCampaigns(params: TCampaignParams) {
  const enabled = useCapability('campaigns')
  const query = useQuery({
    queryKey: campaignKeys.list(params),
    queryFn: () => fetchCampaigns(params),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: CAMPAIGNS_STALE_TIME,
    refetchInterval: (current) =>
      current.state.data?.data.some((campaign) => campaign.status === 'running')
        ? LIVE_POLL_MS
        : false,
  })
  const pageKey = useCallback((page: number) => campaignKeys.list({ ...params, page }), [params])
  const pageFn = useCallback((page: number) => fetchCampaigns({ ...params, page }), [params])
  usePrefetchNextPage({
    pagination: enabled ? query.data?.pagination : undefined,
    queryKey: pageKey,
    queryFn: pageFn,
    staleTime: CAMPAIGNS_STALE_TIME,
  })
  return query
}

export function useCampaign(id: string | null) {
  const campaigns = useCapability('campaigns')
  return useQuery({
    queryKey: campaignKeys.detail(id ?? ''),
    queryFn: () => campaignsService.get(id as string).then((res) => res.data),
    enabled: campaigns && id !== null,
    refetchInterval: (current) =>
      isLiveCampaign(current.state.data?.status) ? LIVE_POLL_MS : false,
  })
}

export function useCampaignRecipients(id: string, params: TRecipientParams, live: boolean) {
  const campaigns = useCapability('campaigns')
  return useQuery({
    queryKey: campaignKeys.recipientList(id, params),
    queryFn: () => campaignsService.recipients(id, params).then((res) => res.data),
    enabled: campaigns,
    placeholderData: keepPreviousData,
    refetchInterval: live ? LIVE_POLL_MS : false,
  })
}

export function useCampaignPreview(id: string, input: TPreviewInput, enabled: boolean) {
  const campaigns = useCapability('campaigns')
  return useQuery({
    queryKey: campaignKeys.preview(id, input),
    queryFn: () => campaignsService.preview(id, input).then((res) => res.data),
    enabled: campaigns && enabled,
  })
}

type TInvalidateOptions = { quota?: boolean; detail?: boolean; messages?: boolean }

function useInvalidateCampaign() {
  const queryClient = useQueryClient()
  return useCallback(
    (id: string, { quota = false, detail = true, messages = false }: TInvalidateOptions = {}) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: campaignKeys.lists() }),
        detail
          ? queryClient.invalidateQueries({ queryKey: campaignKeys.detail(id) })
          : Promise.all([
              queryClient.invalidateQueries({ queryKey: campaignKeys.recipients(id) }),
              queryClient.invalidateQueries({ queryKey: campaignKeys.previews(id) }),
            ]),
        quota ? queryClient.invalidateQueries({ queryKey: settingsKeys.all }) : null,
        messages ? queryClient.invalidateQueries({ queryKey: messageKeys.lists() }) : null,
        messages ? queryClient.invalidateQueries({ queryKey: messageKeys.counts() }) : null,
      ]),
    [queryClient],
  )
}

function useStoreCampaign() {
  const queryClient = useQueryClient()
  const invalidate = useInvalidateCampaign()
  return useCallback(
    (campaign: TCampaign, options: Omit<TInvalidateOptions, 'detail'> = {}) => {
      queryClient.setQueryData(campaignKeys.detail(campaign.id), campaign)
      return invalidate(campaign.id, { ...options, detail: false })
    },
    [queryClient, invalidate],
  )
}

export function useCreateCampaign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: TCampaignInput) => campaignsService.create(input).then((res) => res.data),
    onSuccess: (campaign) => {
      queryClient.setQueryData(campaignKeys.detail(campaign.id), campaign)
      return queryClient.invalidateQueries({ queryKey: campaignKeys.lists() })
    },
  })
}

export function useUpdateCampaign() {
  const store = useStoreCampaign()
  return useMutation({
    mutationFn: ({ id, ...input }: TCampaignUpdate & { id: string }) =>
      campaignsService.update(id, input).then((res) => res.data),
    onSuccess: (campaign) => store(campaign),
  })
}

export function useRemoveCampaign() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => campaignsService.remove(id).then(() => id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: campaignKeys.lists() }),
  })
}

export function useUploadRecipients() {
  const invalidate = useInvalidateCampaign()
  return useMutation({
    mutationFn: ({ id, ...input }: TRecipientUpload & { id: string }) =>
      campaignsService.uploadRecipients(id, input).then((res) => res.data),
    onSuccess: (_result, { id }) => invalidate(id),
  })
}

export function useClearRecipients() {
  const invalidate = useInvalidateCampaign()
  return useMutation({
    mutationFn: (id: string) => campaignsService.clearRecipients(id).then(() => id),
    onSuccess: (id) => invalidate(id),
  })
}

export function useSendCampaignTest() {
  const queryClient = useQueryClient()
  const invalidate = useInvalidateCampaign()
  return useMutation({
    mutationFn: ({ id, ...input }: TCampaignTestInput & { id: string }) =>
      campaignsService.test(id, input).then((res) => res.data),
    onSuccess: (result, { id }) => {
      queryClient.setQueryData(messageKeys.detail(result.message.id), result.message)
      return invalidate(id, { quota: true, messages: true })
    },
  })
}

export function useLaunchCampaign() {
  const store = useStoreCampaign()
  return useMutation({
    mutationFn: ({ id, ...input }: TLaunchInput & { id: string }) =>
      campaignsService.launch(id, input).then((res) => res.data),
    onSuccess: (campaign) => store(campaign, { quota: true, messages: true }),
  })
}

export function usePauseCampaign() {
  const store = useStoreCampaign()
  return useMutation({
    mutationFn: (id: string) => campaignsService.pause(id).then((res) => res.data),
    onSuccess: (campaign) => store(campaign, { quota: true, messages: true }),
  })
}

export function useResumeCampaign() {
  const store = useStoreCampaign()
  return useMutation({
    mutationFn: ({ id, ...input }: TResumeInput & { id: string }) =>
      campaignsService.resume(id, input).then((res) => res.data),
    onSuccess: (campaign) => store(campaign, { quota: true, messages: true }),
  })
}

export function useCancelCampaign() {
  const store = useStoreCampaign()
  return useMutation({
    mutationFn: (id: string) => campaignsService.cancel(id).then((res) => res.data),
    onSuccess: (campaign) => store(campaign, { quota: true, messages: true }),
  })
}
