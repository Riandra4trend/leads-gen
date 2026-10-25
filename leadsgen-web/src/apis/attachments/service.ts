import { apiClient } from '@/libs/axios'
import { fileToBase64 } from '@/libs/files'
import type { TAttachmentMeta } from './types'

const attachmentPath = (id: string) => `/mail/attachments/${encodeURIComponent(id)}`

export const attachmentsService = {
  upload: async (file: File) =>
    apiClient.put<TAttachmentMeta>('/mail/attachments', await fileToBase64(file), {
      params: { filename: file.name, content_type: file.type || 'application/octet-stream' },
      headers: { 'Content-Type': 'text/plain' },
    }),
  get: (id: string) => apiClient.get<TAttachmentMeta>(attachmentPath(id)),
  download: (id: string) =>
    apiClient.get<string>(`${attachmentPath(id)}/content`, { responseType: 'text' }),
  remove: (id: string) => apiClient.delete(attachmentPath(id)),
}
