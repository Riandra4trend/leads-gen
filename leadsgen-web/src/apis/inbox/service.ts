import type { TMessage } from '@/apis/messages/types'
import { apiClient } from '@/libs/axios'
import type {
  TInbound,
  TInboundSummary,
  TInboundUpdate,
  TInboxParams,
  TInboxResponse,
  TReplyMode,
} from './types'

const inboundPath = (id: string) => `/mail/inbox/${encodeURIComponent(id)}`

export function inboundAttachmentUrl(id: string, position: number): string {
  return `/api${inboundPath(id)}/attachments/${position}`
}

export const inboxService = {
  list: (params: TInboxParams) => apiClient.get<TInboxResponse>('/mail/inbox', { params }),
  get: (id: string) => apiClient.get<TInbound>(inboundPath(id)),
  update: (id: string, input: TInboundUpdate) =>
    apiClient.patch<TInboundSummary>(inboundPath(id), input),
  reply: (id: string, mode: TReplyMode) =>
    apiClient.post<TMessage>(`${inboundPath(id)}/reply`, { mode }),
  attachmentBlob: (id: string, position: number) =>
    apiClient.get<Blob>(`${inboundPath(id)}/attachments/${position}`, { responseType: 'blob' }),
}
