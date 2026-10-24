import { readConfig, type AppConfig } from './config'
import type { LeadsInfo } from './contracts/leads'
import type { MailInfo, Mailer, SendPipeline } from './contracts/mail'
import type { Env } from './env'
import { createLeadsInfo } from './leads/info'
import { leadsSendHooks } from './leads/send-hooks'
import { systemClock, type Clock } from './lib/clock'
import { defaultIds, type Ids } from './lib/ids'
import { createLogger, type Logger } from './lib/log'
import { createLogMailer } from './lib/log-mailer'
import { createMailInfo } from './mail/info'
import { mailSendHooks } from './mail/kind-hooks'
import { createSendPipeline } from './mail/pipeline'
import { createResendMailer } from './mail/resend'

export type BaseDeps = {
  env: Env
  config: AppConfig
  db: D1Database
  files: KVNamespace
  assets: Fetcher
  clock: Clock
  random: () => number
  ids: Ids
  log: Logger
  fetch: typeof fetch
  mailer: Mailer
}

export type Deps = BaseDeps & {
  pipeline: SendPipeline
  mail: MailInfo
  leads: LeadsInfo
}

export type DepsOverrides = Partial<
  Pick<BaseDeps, 'clock' | 'random' | 'ids' | 'log' | 'fetch' | 'mailer'>
> & {
  pipeline?: (base: BaseDeps) => SendPipeline
  mail?: (base: BaseDeps) => MailInfo
  leads?: (base: BaseDeps) => LeadsInfo
}

export function createDeps(env: Env, overrides: DepsOverrides = {}): Deps {
  const config = readConfig(env)
  const ids = overrides.ids ?? defaultIds
  const log = overrides.log ?? createLogger(config.logLevel)
  const fetcher = overrides.fetch ?? globalThis.fetch.bind(globalThis)
  const mailer =
    overrides.mailer ??
    (config.mailerMode === 'log' ? createLogMailer(ids, log) : createResendMailer(config, fetcher))
  const base: BaseDeps = {
    env,
    config,
    db: env.DB,
    files: env.FILES,
    assets: env.ASSETS,
    clock: overrides.clock ?? systemClock,
    random: overrides.random ?? Math.random,
    ids,
    log,
    fetch: fetcher,
    mailer,
  }
  return {
    ...base,
    pipeline: overrides.pipeline
      ? overrides.pipeline(base)
      : createSendPipeline(base, { ...leadsSendHooks(), ...mailSendHooks() }),
    mail: overrides.mail ? overrides.mail(base) : createMailInfo(base),
    leads: overrides.leads ? overrides.leads(base) : createLeadsInfo(base),
  }
}
