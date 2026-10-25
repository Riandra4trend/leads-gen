import { apiClient } from '@/libs/axios'
import type {
  TSuppression,
  TSuppressionInput,
  TSuppressionParams,
  TSuppressionsResponse,
} from './types'

export const suppressionsService = {
  list: (params: TSuppressionParams) =>
    apiClient.get<TSuppressionsResponse>('/mail/suppressions', { params }),
  add: (input: TSuppressionInput) => apiClient.post<TSuppression>('/mail/suppressions', input),
  remove: (address: string) =>
    apiClient.delete(`/mail/suppressions/${encodeURIComponent(address)}`),
}
