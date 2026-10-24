export type Env = {
  DB: D1Database
  FILES: KVNamespace
  ASSETS: Fetcher
  APP_ORIGIN?: string
  EXTRA_ORIGINS?: string
  MAILER?: string
  SENDER_DOMAINS?: string
  DAILY_SEND_CAP?: string
  SEND_PER_TICK?: string
  HUNT_STARTUPS_PER_TICK?: string
  INBOUND_PARSE_MAX_BYTES?: string
  DIRECTORY_TTL_SECONDS?: string
  LOG_LEVEL?: string
  RESEND_API_KEY?: string
  RESEND_WEBHOOK_SECRET?: string
  INBOUND_FORWARD_TO?: string
}
