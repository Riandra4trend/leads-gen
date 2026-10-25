import type { Budget, BudgetCost } from '../lib/budget'

export type ScrapeBudget = Budget & { unusedFetches(): number }

// A per-startup allowance of fetches carved out of the tick budget, which already paid for them;
// whatever scraping leaves unused is refunded afterwards. The tick deadline only stops new
// startups from starting: a started one gets all of its fetches (each has its own timeout), since
// a scrape cut short would wrongly record the startup as having no contact.
export function scrapeBudget(fetches: number): ScrapeBudget {
  let left = fetches
  const affordable = (cost: BudgetCost) =>
    (cost.fetches ?? 0) <= left &&
    (cost.storage ?? 0) === 0 &&
    (cost.sends ?? 0) === 0 &&
    (cost.cpu ?? 0) === 0
  return {
    take: (kind, n = 1) => {
      if (kind !== 'fetches' || !affordable({ fetches: n })) return false
      left -= n
      return true
    },
    canAfford: affordable,
    takeAll: (cost) => {
      if (!affordable(cost)) return false
      left -= cost.fetches ?? 0
      return true
    },
    refund: (kind, n) => {
      if (kind === 'fetches') left = Math.min(fetches, left + n)
    },
    left: (kind) => (kind === 'fetches' ? left : 0),
    expired: () => false,
    unusedFetches: () => left,
  }
}
