export const PBKDF2_ITERATIONS = 100_000
export const MIN_VERIFY_ITERATIONS = 10_000
export const MAX_VERIFY_ITERATIONS = 100_000
export const MIN_PASSWORD_LENGTH = 12
export const MAX_PASSWORD_LENGTH = 256

// Format-valid hash of a discarded random string: unknown or disabled accounts are verified against it,
// so every sign-in attempt costs exactly one PBKDF2 derivation.
export const DUMMY_HASH =
  'pbkdf2_sha256$100000$7g7VOdvNPb2UBXQo5w0Dtg$mY2IpdyRwTHI-zFsv7U-pL8TTwKdhKZjY7i_jEGOlHU'

const HASH_FORMAT = /^pbkdf2_sha256\$(\d{5,6})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/
const SALT_BYTES = 16
const KEY_BITS = 256

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

function fromBase64Url(text: string): Uint8Array {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i]
  return diff === 0
}

export async function derivePbkdf2(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  )
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    key,
    KEY_BITS,
  )
  return new Uint8Array(bits)
}

export async function hashPassword(
  password: string,
  options: { iterations?: number; salt?: Uint8Array } = {},
): Promise<string> {
  const iterations = options.iterations ?? PBKDF2_ITERATIONS
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_VERIFY_ITERATIONS) {
    throw new RangeError(`PBKDF2 iterations must be between 1 and ${MAX_VERIFY_ITERATIONS}`)
  }
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(SALT_BYTES))
  const derived = await derivePbkdf2(password, salt, iterations)
  return `pbkdf2_sha256$${iterations}$${toBase64Url(salt)}$${toBase64Url(derived)}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = HASH_FORMAT.exec(stored)
  if (!match) return false
  const iterations = Number(match[1])
  if (iterations < MIN_VERIFY_ITERATIONS || iterations > MAX_VERIFY_ITERATIONS) return false
  const derived = await derivePbkdf2(password, fromBase64Url(match[2]), iterations)
  return constantTimeEqual(derived, fromBase64Url(match[3]))
}

export function newPasswordProblem(password: string, email: string): string | null {
  const normalized = password.normalize('NFKC')
  if (normalized.length < MIN_PASSWORD_LENGTH) {
    return `must be at least ${MIN_PASSWORD_LENGTH} characters`
  }
  if (normalized.length > MAX_PASSWORD_LENGTH) {
    return `must be at most ${MAX_PASSWORD_LENGTH} characters`
  }
  if (normalized.trim().toLowerCase() === email.trim().toLowerCase()) {
    return 'must not be your email address'
  }
  return null
}
