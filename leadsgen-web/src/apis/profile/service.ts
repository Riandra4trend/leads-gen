import { apiClient } from '@/libs/axios'
import { fileToBase64 } from '@/libs/files'
import type { TProfile, TProfileUpdate } from './types'

export const profileService = {
  get: () => apiClient.get<TProfile>('/profile'),
  update: (input: TProfileUpdate) => apiClient.put<TProfile>('/profile', input),
  uploadResume: async (file: File) =>
    apiClient.put<TProfile>('/profile/resume', await fileToBase64(file), {
      params: { filename: file.name, content_type: file.type || 'application/octet-stream' },
      headers: { 'Content-Type': 'text/plain' },
    }),
  removeResume: () => apiClient.delete<TProfile>('/profile/resume'),
  downloadResume: () => apiClient.get<string>('/profile/resume/content', { responseType: 'text' }),
}
