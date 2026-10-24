const MAX_NEXT_LENGTH = 512

function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

function isUnsafeText(value: string): boolean {
  if (value.includes('\\') || hasControlCharacter(value)) return true
  try {
    return hasControlCharacter(decodeURIComponent(value))
  } catch {
    return true
  }
}

export function safeNext(raw: string | null | undefined, appOrigin: string): string {
  if (raw === null || raw === undefined || raw === '' || raw.length > MAX_NEXT_LENGTH) return '/'
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\')) return '/'
  if (isUnsafeText(raw)) return '/'
  let url: URL
  try {
    url = new URL(raw, appOrigin)
  } catch {
    return '/'
  }
  if (url.origin !== appOrigin) return '/'
  if (url.pathname === '/login' || url.pathname.startsWith('/api/')) return '/'
  return url.pathname + url.search
}
