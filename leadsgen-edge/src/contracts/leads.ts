export type LeadsSettingsCore = {
  senderDisplay: string
  senderSet: boolean
  resumeLoaded: boolean
  huntRunning: boolean
  outreachDailyLimit: number
}

export type LeadsInfo = { settingsCore(): Promise<LeadsSettingsCore> }
