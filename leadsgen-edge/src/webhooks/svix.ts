import { decodeBase64 } from '../lib/base64'
import { hmacSha256, timingSafeEqual } from '../lib/crypto'

export type SvixResult = 'ok' | 'missing_headers' | 'bad_timestamp' | 'stale' | 'bad_signature'

// The reference library's window, in both directions (DESIGN 9.2).
export const SVIX_TOLERANCE_SECONDS = 300
const SECRET_PREFIX = 'whsec_'
const ID_MAX = 128
const TIMESTAMP = /^\d{1,12}$/

const encoder = new TextEncoder()

function decoded(base64: string): Uint8Array | null {
  try {
    return decodeBase64(base64)
  } catch {
    return null
  }
}

function concat(head: Uint8Array, body: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(head.byteLength + body.byteLength)
  bytes.set(head, 0)
  bytes.set(body, head.byteLength)
  return bytes
}

// Hand-written Svix verification (WebCrypto, no SDK). The body is signed exactly as received, so it is
// never re-serialized; each configured secret is tried, which is how a secret is rotated.
export async function verifySvix(
  headers: { id: string | null; timestamp: string | null; signature: string | null },
  rawBody: string | Uint8Array,
  secrets: readonly string[],
  nowSeconds: number,
): Promise<SvixResult> {
  const { id, timestamp, signature } = headers
  if (!id || id.length > ID_MAX || !timestamp || !signature) return 'missing_headers'
  if (!TIMESTAMP.test(timestamp)) return 'bad_timestamp'
  if (Math.abs(nowSeconds - Number(timestamp)) > SVIX_TOLERANCE_SECONDS) return 'stale'

  const candidates = signature
    .split(' ')
    .filter((entry) => entry.startsWith('v1,'))
    .map((entry) => decoded(entry.slice(3)))
    .filter((bytes): bytes is Uint8Array => bytes !== null)
  if (candidates.length === 0) return 'bad_signature'
  const body = typeof rawBody === 'string' ? encoder.encode(rawBody) : rawBody
  const signed = concat(encoder.encode(`${id}.${timestamp}.`), body)
  for (const secret of secrets) {
    if (!secret.startsWith(SECRET_PREFIX)) continue
    const key = decoded(secret.slice(SECRET_PREFIX.length))
    if (key === null || key.byteLength === 0) continue
    const expected = await hmacSha256(key, signed)
    if (candidates.some((candidate) => timingSafeEqual(candidate, expected))) return 'ok'
  }
  return 'bad_signature'
}
