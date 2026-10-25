import { apiClient } from '@/libs/axios'
import type {
  TCancelInput,
  TDraftInput,
  TDraftUpdate,
  TMailCounts,
  TMessage,
  TMessageParams,
  TMessagesResponse,
  TSendInput,
  TSendResult,
} from './types'

const messagePath = (id: string) => `/mail/messages/${encodeURIComponent(id)}`

export const messagesService = {
  list: (params: TMessageParams) => apiClient.get<TMessagesResponse>('/mail/messages', { params }),
  get: (id: string) => apiClient.get<TMessage>(messagePath(id)),
  createDraft: (input: TDraftInput) => apiClient.post<TMessage>('/mail/messages', input),
  saveDraft: (id: string, input: TDraftUpdate) => apiClient.put<TMessage>(messagePath(id), input),
  remove: (id: string) => apiClient.delete(messagePath(id)),
  send: (id: string, input: TSendInput) =>
    apiClient.post<TSendResult>(`${messagePath(id)}/send`, input),
  cancel: (id: string, input: TCancelInput) =>
    apiClient.post<TMessage>(`${messagePath(id)}/cancel`, input),
  retry: (id: string) => apiClient.post<TMessage>(`${messagePath(id)}/retry`, {}),
  duplicate: (id: string) => apiClient.post<TMessage>(`${messagePath(id)}/duplicate`, {}),
  counts: () => apiClient.get<TMailCounts>('/mail/counts'),
}
