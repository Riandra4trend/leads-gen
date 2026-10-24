import type { TickStep } from '../contracts/scheduler'

export const sweepStep: TickStep = { name: 'sweep', cleanupOnly: false, run: async () => {} }

export const campaignStep: TickStep = { name: 'campaigns', cleanupOnly: false, run: async () => {} }

export const dispatchStep: TickStep = { name: 'dispatch', cleanupOnly: false, run: async () => {} }

export const mailCleanupStep: TickStep = {
  name: 'mail_cleanup',
  cleanupOnly: true,
  run: async () => {},
}
