import type { Env } from './env'
import { isEmailAddress } from './lib/email-address'
import { createLogger, type LogLevel } from './lib/log'

export type { LogLevel } from './lib/log'
export type MailerMode = 'resend' | 'log'

export type AppConfig = {
  appOrigin: string
  allowedOrigins: ReadonlySet<string>
  mailerMode: MailerMode
  senderDomains: readonly string[]
  dailySendCapDefault: number
  sendPerTick: number
  huntStartupsPerTick: number
  inboundParseMaxBytes: number
  directoryTtlMs: number
  logLevel: LogLevel
  resendApiKey: string | null
  resendWebhookSecrets: readonly string[]
  inboundForwardTo: string | null
  mailerConfigured: boolean
}

const DEFAULT_APP_ORIGIN = 'https://sales.weaveward.com'
const DEFAULT_SENDER_DOMAINS = ['weaveward.com']
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error']

const memo = new WeakMap<Env, AppConfig>()
const warnedKeys = new Set<string>()
const configLog = createLogger('warn')

function warnInvalid(key: keyof Env): void {
  if (warnedKeys.has(key)) return
  warnedKeys.add(key)
  configLog.warn('config.invalid', { key })
}

function parseOrigin(value: string): string | null {
  const trimmed = value.trim().replace(/\/$/, '')
  try {
    const url = new URL(trimmed)
    const httpLike = url.protocol === 'http:' || url.protocol === 'https:'
    return httpLike && url.origin === trimmed ? trimmed : null
  } catch {
    return null
  }
}

function readOrigin(env: Env): string {
  const raw = env.APP_ORIGIN
  if (raw === undefined || raw.trim() === '') return DEFAULT_APP_ORIGIN
  const origin = parseOrigin(raw)
  if (origin === null) warnInvalid('APP_ORIGIN')
  return origin ?? DEFAULT_APP_ORIGIN
}

function readExtraOrigins(env: Env): string[] {
  const entries = (env.EXTRA_ORIGINS ?? '').split(',').map((entry) => entry.trim())
  const origins: string[] = []
  for (const entry of entries.filter((item) => item !== '')) {
    const origin = parseOrigin(entry)
    if (origin === null) warnInvalid('EXTRA_ORIGINS')
    else origins.push(origin)
  }
  return origins
}

function readMailerMode(env: Env): MailerMode {
  const raw = env.MAILER?.trim().toLowerCase()
  if (raw === undefined || raw === '') return 'log'
  if (raw === 'resend' || raw === 'log') return raw
  warnInvalid('MAILER')
  return 'log'
}

function readSenderDomains(env: Env): string[] {
  if (env.SENDER_DOMAINS === undefined) return DEFAULT_SENDER_DOMAINS
  const domains: string[] = []
  for (const entry of env.SENDER_DOMAINS.split(',')) {
    const domain = entry.trim().toLowerCase()
    if (domain === '') continue
    if (HOSTNAME.test(domain)) domains.push(domain)
    else warnInvalid('SENDER_DOMAINS')
  }
  return domains
}

type NumericVar =
  | 'DAILY_SEND_CAP'
  | 'SEND_PER_TICK'
  | 'HUNT_STARTUPS_PER_TICK'
  | 'INBOUND_PARSE_MAX_BYTES'
  | 'DIRECTORY_TTL_SECONDS'

function readInt(env: Env, key: NumericVar, fallback: number, min: number, max: number): number {
  const raw = env[key]?.trim()
  if (raw === undefined || raw === '') return fallback
  if (!/^\d+$/.test(raw)) {
    warnInvalid(key)
    return fallback
  }
  const value = Number(raw)
  if (value < min || value > max) warnInvalid(key)
  return Math.min(max, Math.max(min, value))
}

function readLogLevel(env: Env): LogLevel {
  const raw = env.LOG_LEVEL?.trim().toLowerCase()
  if (raw === undefined || raw === '') return 'info'
  const level = LOG_LEVELS.find((candidate) => candidate === raw)
  if (level === undefined) warnInvalid('LOG_LEVEL')
  return level ?? 'info'
}

function readSecret(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

function readWebhookSecrets(env: Env): string[] {
  const entries = (env.RESEND_WEBHOOK_SECRET ?? '').split(/\s+/).filter((entry) => entry !== '')
  const secrets = entries.filter((entry) => entry.startsWith('whsec_') && entry.length > 6)
  if (secrets.length !== entries.length) warnInvalid('RESEND_WEBHOOK_SECRET')
  return secrets
}

function readForwardTo(env: Env): string | null {
  const value = readSecret(env.INBOUND_FORWARD_TO)
  if (value !== null && !isEmailAddress(value)) {
    warnInvalid('INBOUND_FORWARD_TO')
    return null
  }
  return value
}

function buildConfig(env: Env): AppConfig {
  const appOrigin = readOrigin(env)
  const mailerMode = readMailerMode(env)
  const resendApiKey = readSecret(env.RESEND_API_KEY)
  return {
    appOrigin,
    allowedOrigins: new Set([appOrigin, ...readExtraOrigins(env)]),
    mailerMode,
    senderDomains: readSenderDomains(env),
    dailySendCapDefault: readInt(env, 'DAILY_SEND_CAP', 50, 0, 100),
    sendPerTick: readInt(env, 'SEND_PER_TICK', 5, 1, 10),
    huntStartupsPerTick: readInt(env, 'HUNT_STARTUPS_PER_TICK', 2, 1, 4),
    inboundParseMaxBytes: readInt(env, 'INBOUND_PARSE_MAX_BYTES', 524_288, 65_536, 2_097_152),
    directoryTtlMs: readInt(env, 'DIRECTORY_TTL_SECONDS', 3600, 600, 86_400) * 1000,
    logLevel: readLogLevel(env),
    resendApiKey,
    resendWebhookSecrets: readWebhookSecrets(env),
    inboundForwardTo: readForwardTo(env),
    mailerConfigured: mailerMode === 'log' || resendApiKey !== null,
  }
}

export function readConfig(env: Env): AppConfig {
  const cached = memo.get(env)
  if (cached) return cached
  const config = buildConfig(env)
  memo.set(env, config)
  return config
}
