import { describe, expect, it } from 'vitest'
import {
  CPU_UNITS,
  createBudget,
  REQUEST_LIMITS,
  TICK_LIMITS,
  type BudgetLimits,
} from '../../src/lib/budget'
import { fixedClock } from '../support/clock'

const LIMITS: BudgetLimits = { fetches: 3, storage: 4, sends: 1, cpu: 6, deadlineMs: 1000 }

describe('budget', () => {
  it('exposes the documented limits and CPU units', () => {
    expect(TICK_LIMITS).toEqual({ fetches: 40, storage: 40, cpu: 16, deadlineMs: 40_000 })
    expect(REQUEST_LIMITS).toEqual({
      fetches: 40,
      storage: 45,
      sends: 2,
      cpu: 16,
      deadlineMs: 25_000,
    })
    expect(CPU_UNITS).toEqual({ tick: 1, send: 1, materialize: 1, startup: 6, directorySync: 8 })
  })

  it('takes units until a kind runs out', () => {
    const budget = createBudget(LIMITS, fixedClock(0))
    expect(budget.take('fetches')).toBe(true)
    expect(budget.take('fetches', 2)).toBe(true)
    expect(budget.take('fetches')).toBe(false)
    expect(budget.left('fetches')).toBe(0)
    expect(budget.left('storage')).toBe(4)
  })

  it('takes a combined cost only when every kind fits', () => {
    const budget = createBudget(LIMITS, fixedClock(0))
    expect(budget.canAfford({ fetches: 3, cpu: 7 })).toBe(false)
    expect(budget.takeAll({ fetches: 3, cpu: 7 })).toBe(false)
    expect(budget.left('fetches')).toBe(3)
    expect(budget.takeAll({ fetches: 2, cpu: 6, sends: 1 })).toBe(true)
    expect(budget.left('cpu')).toBe(0)
    expect(budget.canAfford({ sends: 1 })).toBe(false)
    expect(budget.canAfford({})).toBe(true)
  })

  it('refunds without exceeding the original limit', () => {
    const budget = createBudget(LIMITS, fixedClock(0))
    budget.takeAll({ fetches: 3 })
    budget.refund('fetches', 2)
    expect(budget.left('fetches')).toBe(2)
    budget.refund('fetches', 10)
    expect(budget.left('fetches')).toBe(3)
  })

  it('stops handing out units after the deadline', () => {
    const clock = fixedClock(5000)
    const budget = createBudget(LIMITS, clock)
    expect(budget.expired()).toBe(false)
    clock.advance(999)
    expect(budget.take('storage')).toBe(true)
    clock.advance(1)
    expect(budget.expired()).toBe(true)
    expect(budget.take('storage')).toBe(false)
    expect(budget.canAfford({ storage: 1 })).toBe(false)
    expect(budget.takeAll({ storage: 1 })).toBe(false)
    expect(budget.left('storage')).toBe(3)
  })
})
