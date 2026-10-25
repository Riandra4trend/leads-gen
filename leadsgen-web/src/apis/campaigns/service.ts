import type { TSendResult } from '@/apis/messages/types'
import { apiClient } from '@/libs/axios'
import type {
  TCampaign,
  TCampaignInput,
  TCampaignParams,
  TCampaignPreview,
  TCampaignsResponse,
  TCampaignTestInput,
  TCampaignUpdate,
  TLaunchInput,
  TPreviewInput,
  TRecipientParams,
  TRecipientsResponse,
  TRecipientUpload,
  TRecipientUploadResult,
  TResumeInput,
} from './types'

const campaignPath = (id: string) => `/mail/campaigns/${encodeURIComponent(id)}`

export const campaignsService = {
  list: (params: TCampaignParams) =>
    apiClient.get<TCampaignsResponse>('/mail/campaigns', { params }),
  get: (id: string) => apiClient.get<TCampaign>(campaignPath(id)),
  create: (input: TCampaignInput) => apiClient.post<TCampaign>('/mail/campaigns', input),
  update: (id: string, input: TCampaignUpdate) => apiClient.put<TCampaign>(campaignPath(id), input),
  remove: (id: string) => apiClient.delete(campaignPath(id)),
  uploadRecipients: (id: string, input: TRecipientUpload) =>
    apiClient.post<TRecipientUploadResult>(`${campaignPath(id)}/recipients`, input),
  recipients: (id: string, params: TRecipientParams) =>
    apiClient.get<TRecipientsResponse>(`${campaignPath(id)}/recipients`, { params }),
  clearRecipients: (id: string) => apiClient.delete(`${campaignPath(id)}/recipients`),
  preview: (id: string, input: TPreviewInput) =>
    apiClient.post<TCampaignPreview>(`${campaignPath(id)}/preview`, input),
  test: (id: string, input: TCampaignTestInput) =>
    apiClient.post<TSendResult>(`${campaignPath(id)}/test`, input),
  launch: (id: string, input: TLaunchInput) =>
    apiClient.post<TCampaign>(`${campaignPath(id)}/launch`, input),
  pause: (id: string) => apiClient.post<TCampaign>(`${campaignPath(id)}/pause`, {}),
  resume: (id: string, input: TResumeInput) =>
    apiClient.post<TCampaign>(`${campaignPath(id)}/resume`, input),
  cancel: (id: string) => apiClient.post<TCampaign>(`${campaignPath(id)}/cancel`, {}),
}
