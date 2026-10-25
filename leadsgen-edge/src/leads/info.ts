import type { LeadsInfo } from '../contracts/leads'
import type { BaseDeps } from '../deps'
import { formatFrom } from '../lib/email-address'

const SETTINGS_CORE_SQL = `SELECT sender_address, sender_name, resume_attachment_id IS NOT NULL AS resume_loaded,
  daily_limit
FROM outreach_profile WHERE id = 1`
const HUNT_RUNNING_SQL = 'SELECT 1 AS running FROM hunt_runs WHERE active_slot = 1'

type CoreRow = {
  sender_address: string
  sender_name: string | null
  resume_loaded: number
  daily_limit: number
}

export function createLeadsInfo(deps: BaseDeps): LeadsInfo {
  return {
    settingsCore: async () => {
      const db = deps.db
      const [profileResult, huntResult] = await db.batch([
        db.prepare(SETTINGS_CORE_SQL),
        db.prepare(HUNT_RUNNING_SQL),
      ])
      const row = profileResult.results[0] as CoreRow | undefined
      const senderAddress = row?.sender_address ?? ''
      return {
        senderDisplay: formatFrom(row?.sender_name ?? null, senderAddress),
        senderSet: senderAddress !== '',
        resumeLoaded: row?.resume_loaded === 1,
        huntRunning: huntResult.results.length > 0,
        outreachDailyLimit: row?.daily_limit ?? 20,
      }
    },
  }
}
