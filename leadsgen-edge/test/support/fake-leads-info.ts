import type { LeadsInfo, LeadsSettingsCore } from '../../src/contracts/leads'

export const DEFAULT_SETTINGS_CORE: LeadsSettingsCore = {
  senderDisplay: 'Riandra Diva <riandradiva@weaveward.com>',
  senderSet: true,
  resumeLoaded: true,
  huntRunning: false,
  outreachDailyLimit: 20,
}

export function fakeLeadsInfo(values: Partial<LeadsSettingsCore> = {}): LeadsInfo {
  return { settingsCore: async () => ({ ...DEFAULT_SETTINGS_CORE, ...values }) }
}
