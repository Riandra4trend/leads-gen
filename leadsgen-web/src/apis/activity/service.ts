import { apiClient } from '@/libs/axios'
import type { TActivityParams, TActivityResponse } from './types'

export const activityService = {
  list: (params: TActivityParams & { page: number }) =>
    apiClient.get<TActivityResponse>('/activity', { params }),
}
