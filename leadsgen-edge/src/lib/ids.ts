import { encodeBase64Url } from './base64'

export type IdPrefix =
  'usr' | 'msg' | 'att' | 'inb' | 'cmp' | 'rcp' | 'tpl' | 'idn' | 'hnt' | 'tick' | 'req' | 'lease'

export type Ids = { newId(prefix: IdPrefix): string }

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TIME_LENGTH = 10
const RANDOM_LENGTH = 16

export function ulid(now: number = Date.now()): string {
  let time = ''
  let remaining = now
  for (let i = 0; i < TIME_LENGTH; i++) {
    time = CROCKFORD[remaining % 32] + time
    remaining = Math.floor(remaining / 32)
  }
  const random = crypto.getRandomValues(new Uint8Array(RANDOM_LENGTH))
  let suffix = ''
  for (const byte of random) {
    suffix += CROCKFORD[byte % 32]
  }
  return time + suffix
}

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`
}

export const defaultIds: Ids = { newId }

export function randomToken(bytes: number): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(bytes)))
}
