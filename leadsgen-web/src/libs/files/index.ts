const REVOKE_DELAY_MS = 10_000
const MEGABYTE = 1024 * 1024

const REFUSED_EXTENSIONS = new Set([
  'exe',
  'bat',
  'cmd',
  'com',
  'scr',
  'js',
  'vbs',
  'ps1',
  'msi',
  'jar',
  'apk',
  'dll',
  'lnk',
  'iso',
])

export type TAttachmentLimits = {
  maxFiles: number
  maxFileBytes: number
  maxTotalBytes: number
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / MEGABYTE)} MB`
}

export function refusedExtension(filename: string): string | null {
  const dot = filename.lastIndexOf('.')
  if (dot === -1) {
    return null
  }
  const extension = filename.slice(dot + 1).toLowerCase()
  return REFUSED_EXTENSIONS.has(extension) ? extension : null
}

export function attachmentProblem(
  file: { name: string; size: number },
  count: number,
  total: number,
  limits: TAttachmentLimits,
): string | null {
  const extension = refusedExtension(file.name)
  if (extension !== null) {
    return `.${extension} files cannot be attached`
  }
  if (count >= limits.maxFiles) {
    return `Attach at most ${limits.maxFiles} files`
  }
  if (file.size > limits.maxFileBytes) {
    return `Each file must be ${megabytes(limits.maxFileBytes)} or less`
  }
  if (total + file.size > limits.maxTotalBytes) {
    return `Attachments must total ${megabytes(limits.maxTotalBytes)} or less`
  }
  return null
}

export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'))
    reader.readAsDataURL(blob)
  })
}

export async function fileToBase64(file: Blob): Promise<string> {
  const dataUrl = await blobToDataUrl(file)
  return dataUrl.slice(dataUrl.indexOf(',') + 1)
}

export function base64ToBlob(base64: string, type: string): Blob {
  const binary = atob(base64.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }
  return new Blob([bytes], { type })
}

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS)
}
