// Same id shape as src/lib/ids.ts (prefix + 26-character ULID). That module cannot be imported here,
// because Node's type stripping needs explicit file extensions on relative imports.
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const TIME_LENGTH = 10
const RANDOM_LENGTH = 16

export type ScriptIdPrefix = 'usr' | 'att'

export function ulid(now: number = Date.now()): string {
  let time = ''
  let remaining = now
  for (let index = 0; index < TIME_LENGTH; index++) {
    time = CROCKFORD[remaining % 32] + time
    remaining = Math.floor(remaining / 32)
  }
  let suffix = ''
  for (const byte of crypto.getRandomValues(new Uint8Array(RANDOM_LENGTH))) {
    suffix += CROCKFORD[byte % 32]
  }
  return time + suffix
}

export function newId(prefix: ScriptIdPrefix, now: number = Date.now()): string {
  return `${prefix}_${ulid(now)}`
}

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10)
}
