import type { LeadsInfo } from '../contracts/leads'
import type { BaseDeps } from '../deps'

export function createLeadsInfo(deps: BaseDeps): LeadsInfo {
  void deps
  return {
    settingsCore: async () => ({
      senderDisplay: '',
      senderSet: false,
      resumeLoaded: false,
      huntRunning: false,
      outreachDailyLimit: 20,
    }),
  }
}
