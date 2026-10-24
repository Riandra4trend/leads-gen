import type { Clock } from './clock'

export type BudgetKind = 'fetches' | 'storage' | 'sends' | 'cpu'
export type BudgetCost = Partial<Record<BudgetKind, number>>
export type BudgetLimits = Record<BudgetKind, number> & { deadlineMs: number }

export type Budget = {
  take(kind: BudgetKind, n?: number): boolean
  canAfford(cost: BudgetCost): boolean
  takeAll(cost: BudgetCost): boolean
  refund(kind: BudgetKind, n: number): void
  left(kind: BudgetKind): number
  expired(): boolean
}

export const TICK_LIMITS = { fetches: 40, storage: 40, cpu: 16, deadlineMs: 40_000 }
export const REQUEST_LIMITS = { fetches: 40, storage: 45, sends: 2, cpu: 16, deadlineMs: 25_000 }
export const CPU_UNITS = { tick: 1, send: 1, materialize: 1, startup: 6, directorySync: 8 } as const

const KINDS: readonly BudgetKind[] = ['fetches', 'storage', 'sends', 'cpu']

export function createBudget(limits: BudgetLimits, clock: Clock): Budget {
  const deadline = clock.now() + limits.deadlineMs
  const remaining: Record<BudgetKind, number> = {
    fetches: limits.fetches,
    storage: limits.storage,
    sends: limits.sends,
    cpu: limits.cpu,
  }
  const expired = () => clock.now() >= deadline
  const canAfford = (cost: BudgetCost) =>
    !expired() && KINDS.every((kind) => (cost[kind] ?? 0) <= remaining[kind])

  return {
    take: (kind, n = 1) => {
      if (expired() || remaining[kind] < n) return false
      remaining[kind] -= n
      return true
    },
    canAfford,
    takeAll: (cost) => {
      if (!canAfford(cost)) return false
      for (const kind of KINDS) remaining[kind] -= cost[kind] ?? 0
      return true
    },
    refund: (kind, n) => {
      remaining[kind] = Math.min(limits[kind], remaining[kind] + n)
    },
    left: (kind) => remaining[kind],
    expired,
  }
}
