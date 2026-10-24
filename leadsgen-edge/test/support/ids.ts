import type { IdPrefix, Ids } from '../../src/lib/ids'

export type SequentialIds = Ids & { reset(): void }

export function sequentialIds(): SequentialIds {
  const counters = new Map<IdPrefix, number>()
  return {
    newId: (prefix) => {
      const next = (counters.get(prefix) ?? 0) + 1
      counters.set(prefix, next)
      return `${prefix}_${String(next).padStart(6, '0')}`
    },
    reset: () => counters.clear(),
  }
}
