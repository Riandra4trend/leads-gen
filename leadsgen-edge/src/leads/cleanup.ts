import type { TickStep } from '../contracts/scheduler'

export const leadsCleanupStep: TickStep = {
  name: 'leads_cleanup',
  cleanupOnly: true,
  run: async () => {},
}
