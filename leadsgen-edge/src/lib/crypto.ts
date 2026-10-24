const encoder = new TextEncoder()

type BytesInput = string | ArrayBuffer | Uint8Array

function toBytes(input: BytesInput): Uint8Array {
  if (typeof input === 'string') return encoder.encode(input)
  return input instanceof Uint8Array ? input : new Uint8Array(input)
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(input: BytesInput): Promise<string> {
  return toHex(await crypto.subtle.digest('SHA-256', toBytes(input)))
}

export async function hmacSha256(key: BytesInput, data: BytesInput): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    toBytes(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, toBytes(data)))
}

export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false
  return crypto.subtle.timingSafeEqual(a, b)
}
