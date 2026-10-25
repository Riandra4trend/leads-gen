import { useMutation } from '@tanstack/react-query'
import { base64ToBlob, saveBlob } from '@/libs/files'
import { attachmentsService } from './service'
import type { TAttachmentMeta } from './types'

function headerFilename(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') {
    return null
  }
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function useUploadAttachment() {
  return useMutation({
    mutationFn: (file: File) => attachmentsService.upload(file).then((res) => res.data),
  })
}

export function useDownloadAttachment() {
  return useMutation({
    mutationFn: async (attachment: TAttachmentMeta) => {
      const response = await attachmentsService.download(attachment.id)
      const filename = headerFilename(response.headers['x-attachment-filename'])
      saveBlob(
        base64ToBlob(response.data, 'application/octet-stream'),
        filename ?? attachment.filename,
      )
    },
  })
}

export function useRemoveAttachment() {
  return useMutation({
    mutationFn: (id: string) => attachmentsService.remove(id).then(() => id),
  })
}
