export type TCapability =
  | 'auth'
  | 'mail'
  | 'inbox'
  | 'campaigns'
  | 'templates'
  | 'suppressions'
  | 'activity'
  | 'profile'
  | 'hunt_control'

export type TSessionUser = {
  id: string
  email: string
  name: string | null
}

export type TQuotaSummary = {
  day: string
  sent_today: number
  daily_cap: number
  remaining: number
  outreach_sent_today: number
  outreach_daily_limit: number
  resets_at: string
  paused_until: string | null
  pause_reason: 'config_error' | 'quota_exhausted' | null
}

export type TIdentityOption = {
  id: string
  address: string
  display_name: string | null
  is_default: boolean
}

export type TSystemSummary = {
  scheduler_healthy: boolean
  last_tick_at: string | null
  provider_health: 'ok' | 'config_error' | 'quota_exhausted'
  provider_detail: string | null
}

export type TSettings = {
  mailer_provider: string
  mailer_configured: boolean
  sender: string
  resume_loaded: boolean
  hunt_running: boolean
  capabilities?: string[]
  user?: TSessionUser
  quota?: TQuotaSummary
  sender_domains?: string[]
  identities?: TIdentityOption[]
  system?: TSystemSummary
}
