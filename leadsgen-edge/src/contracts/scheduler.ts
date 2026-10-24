import type { Deps } from '../deps'
import type { Budget } from '../lib/budget'

export type TickSummary = {
  steps: Record<string, Record<string, number>>
  errors: { step: string; message: string }[]
}

export type TickContext = {
  deps: Deps
  ctx: ExecutionContext
  now: number
  tickId: string
  budget: Budget
  summary: TickSummary
  isCleanupTick: boolean
}

export type TickStep = { name: string; cleanupOnly: boolean; run(t: TickContext): Promise<void> }
