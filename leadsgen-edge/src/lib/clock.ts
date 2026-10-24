export type Clock = { now(): number }

export type FixedClock = Clock & {
  advance(ms: number): number
  set(ms: number): void
}

export const systemClock: Clock = { now: () => Date.now() }

export function fixedClock(start: number): FixedClock {
  let current = start
  return {
    now: () => current,
    advance: (ms) => {
      current += ms
      return current
    },
    set: (ms) => {
      current = ms
    },
  }
}
