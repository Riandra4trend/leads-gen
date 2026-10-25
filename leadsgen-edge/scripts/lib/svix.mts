const SECRET_PREFIX = 'whsec_'

// Svix signs `${id}.${timestamp}.${body}` with HMAC-SHA256 under the base64 key after the whsec_
// prefix, and sends `v1,<base64 signature>` in the svix-signature header.
export async function svixSignature(
  secret: string,
  id: string,
  timestamp: string,
  body: string,
): Promise<string> {
  if (!secret.startsWith(SECRET_PREFIX)) throw new Error('A Svix secret starts with whsec_')
  const keyBytes = Uint8Array.from(atob(secret.slice(SECRET_PREFIX.length)), (char) =>
    char.charCodeAt(0),
  )
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signed = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${id}.${timestamp}.${body}`),
  )
  let binary = ''
  for (const byte of new Uint8Array(signed)) binary += String.fromCharCode(byte)
  return `v1,${btoa(binary)}`
}
