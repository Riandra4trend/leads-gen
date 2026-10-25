import { apiClient } from '@/libs/axios'
import type { TMailConfig, TMailConfigInput, TQuota } from './types'

export const mailSettingsService = {
  getConfig: () => apiClient.get<TMailConfig>('/mail/config'),
  updateConfig: (input: TMailConfigInput) => apiClient.put<TMailConfig>('/mail/config', input),
  getQuota: () => apiClient.get<TQuota>('/mail/quota'),
}
