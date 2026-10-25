import { apiClient } from '@/libs/axios'
import type { TChangePasswordInput, TChangePasswordResult, TLogoutResult } from './types'

export const authService = {
  logout: () => apiClient.post<TLogoutResult>('/auth/logout', {}),
  changePassword: (input: TChangePasswordInput) =>
    apiClient.post<TChangePasswordResult>('/auth/password', input),
}
