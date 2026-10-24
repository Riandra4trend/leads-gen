const CHUNK = 0x8000
const BASE64_ALPHABET = /^[A-Za-z0-9+/]*={0,2}$/

export function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(binary)
}

export function decodeBase64(text: string): Uint8Array {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function paddingOf(base64: string): number {
  return base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
}

export function decodedLengthFor(encodedLength: number, padding: number): number {
  return Math.floor((encodedLength * 3) / 4) - padding
}

export function decodedLength(base64: string): number {
  return decodedLengthFor(base64.length, paddingOf(base64))
}

export function isLikelyBase64(sample: string): boolean {
  return BASE64_ALPHABET.test(sample)
}
