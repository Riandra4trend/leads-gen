import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  derivePbkdf2,
  DUMMY_HASH,
  hashPassword,
  MAX_VERIFY_ITERATIONS,
  MIN_VERIFY_ITERATIONS,
  newPasswordProblem,
  PBKDF2_ITERATIONS,
  verifyPassword,
} from '../../src/auth/password'

const VECTOR_HEX = '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b'
const HASH_FORMAT = /^pbkdf2_sha256\$(\d{5,6})\$([A-Za-z0-9_-]{22})\$([A-Za-z0-9_-]{43})$/

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function base64UrlOfHex(value: string): string {
  const bytes = value.match(/../g)!.map((pair) => parseInt(pair, 16))
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
}

describe('password hashing', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('pins the production PBKDF2 iteration count and the verify window', () => {
    expect(PBKDF2_ITERATIONS).toBe(100_000)
    expect(MIN_VERIFY_ITERATIONS).toBe(10_000)
    expect(MAX_VERIFY_ITERATIONS).toBe(100_000)
  })

  it('matches the PBKDF2-HMAC-SHA256 test vector through the deriveBits path', async () => {
    const derived = await derivePbkdf2('password', new TextEncoder().encode('salt'), 1)
    expect(hex(derived)).toBe(VECTOR_HEX)
  })

  it('formats hashes as pbkdf2_sha256$iterations$salt$key', async () => {
    const salt = new TextEncoder().encode('salt')
    const hash = await hashPassword('password', { iterations: 1, salt })
    expect(hash).toBe(`pbkdf2_sha256$1$c2FsdA$${base64UrlOfHex(VECTOR_HEX)}`)
  })

  it('round trips a password and rejects a wrong one', async () => {
    const hash = await hashPassword('correct horse battery staple', { iterations: 10_000 })
    expect(hash).toMatch(HASH_FORMAT)
    expect(await verifyPassword('correct horse battery staple', hash)).toBe(true)
    expect(await verifyPassword('correct horse battery stapler', hash)).toBe(false)
  })

  it('normalizes passwords with NFKC before deriving', async () => {
    const hash = await hashPassword('ﬁne passphrase', { iterations: 10_000 })
    expect(await verifyPassword('fine passphrase', hash)).toBe(true)
  })

  it('refuses out-of-range counts and malformed strings without deriving', async () => {
    const hash = await hashPassword('correct horse battery staple', { iterations: 10_000 })
    const spy = vi.spyOn(crypto.subtle, 'deriveBits')
    const tooMany = hash.replace('$10000$', '$200000$')
    const tooFew = hash.replace('$10000$', '$09999$')
    const malformed = [
      '',
      'plain-text-password',
      hash.replace('pbkdf2_sha256', 'pbkdf2_sha1'),
      `${hash}x`,
      hash.slice(0, -1),
    ]
    for (const stored of [tooMany, tooFew, ...malformed]) {
      expect(await verifyPassword('correct horse battery staple', stored)).toBe(false)
    }
    expect(spy).not.toHaveBeenCalled()
  })

  it('never hashes above the production cap', async () => {
    await expect(hashPassword('anything', { iterations: 100_001 })).rejects.toThrow(RangeError)
  })

  it('uses a format-valid dummy hash that verifies false', async () => {
    expect(DUMMY_HASH).toMatch(HASH_FORMAT)
    expect(Number(HASH_FORMAT.exec(DUMMY_HASH)![1])).toBe(PBKDF2_ITERATIONS)
    expect(await verifyPassword('password', DUMMY_HASH)).toBe(false)
    expect(await verifyPassword('', DUMMY_HASH)).toBe(false)
  })

  it('enforces the new-password rules', () => {
    expect(newPasswordProblem('short', 'a@b.co')).toMatch(/at least 12/)
    expect(newPasswordProblem('x'.repeat(257), 'a@b.co')).toMatch(/at most 256/)
    expect(newPasswordProblem('Riandra@Weaveward.com', 'riandra@weaveward.com')).toMatch(/email/)
    expect(newPasswordProblem('a perfectly fine password', 'a@b.co')).toBeNull()
  })
})
