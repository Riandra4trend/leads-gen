import { useQuery } from '@tanstack/react-query'
import { inboxKeys, inboxService, type TInbound, type TInboundAttachment } from '@/apis/inbox'
import { normalizeContentId, type TInlineImages } from '@/libs/email-html'
import { blobToDataUrl } from '@/libs/files'

const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024

function mediaType(contentType: string): string {
  return contentType.split(';')[0].trim().toLowerCase()
}

export function inlineImageCandidates(message: TInbound): TInboundAttachment[] {
  return message.attachments.filter(
    (attachment) =>
      attachment.stored &&
      attachment.content_id !== null &&
      mediaType(attachment.content_type).startsWith('image/') &&
      attachment.size_bytes <= MAX_INLINE_IMAGE_BYTES,
  )
}

async function loadInlineImage(
  messageId: string,
  attachment: TInboundAttachment,
): Promise<[string, string] | null> {
  const response = await inboxService.attachmentBlob(messageId, attachment.position)
  if (response.data.size > MAX_INLINE_IMAGE_BYTES) {
    return null
  }
  const image = new Blob([response.data], { type: mediaType(attachment.content_type) })
  return [normalizeContentId(attachment.content_id ?? ''), await blobToDataUrl(image)]
}

export function useCidImages(message: TInbound, enabled: boolean) {
  const candidates = inlineImageCandidates(message)
  return useQuery({
    queryKey: inboxKeys.inlineImages(message.id),
    queryFn: async (): Promise<TInlineImages> => {
      const loaded = await Promise.all(
        candidates.map((attachment) => loadInlineImage(message.id, attachment)),
      )
      return Object.fromEntries(loaded.filter((entry) => entry !== null))
    },
    enabled: enabled && candidates.length > 0,
    staleTime: Infinity,
  })
}
