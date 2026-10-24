import { describe, expect, it } from 'vitest'
import { readConfig } from '../../src/config'
import { testEnv } from '../support/worker'

const UNSET = {
  APP_ORIGIN: undefined,
  EXTRA_ORIGINS: undefined,
  MAILER: undefined,
  SENDER_DOMAINS: undefined,
  DAILY_SEND_CAP: undefined,
  SEND_PER_TICK: undefined,
  HUNT_STARTUPS_PER_TICK: undefined,
  INBOUND_PARSE_MAX_BYTES: undefined,
  DIRECTORY_TTL_SECONDS: undefined,
  LOG_LEVEL: undefined,
  RESEND_API_KEY: undefined,
  RESEND_WEBHOOK_SECRET: undefined,
  INBOUND_FORWARD_TO: undefined,
}

describe('readConfig', () => {
  it('applies fail-safe defaults when vars are missing', () => {
    const config = readConfig(testEnv(UNSET))
    expect(config).toMatchObject({
      appOrigin: 'https://sales.weaveward.com',
      mailerMode: 'log',
      senderDomains: ['weaveward.com'],
      dailySendCapDefault: 50,
      sendPerTick: 5,
      huntStartupsPerTick: 2,
      inboundParseMaxBytes: 524_288,
      directoryTtlMs: 3_600_000,
      logLevel: 'info',
      resendApiKey: null,
      resendWebhookSecrets: [],
      inboundForwardTo: null,
      mailerConfigured: true,
    })
    expect([...config.allowedOrigins]).toEqual(['https://sales.weaveward.com'])
  })

  it('clamps numbers and falls back on invalid values without throwing', () => {
    const config = readConfig(
      testEnv({
        ...UNSET,
        DAILY_SEND_CAP: '500',
        SEND_PER_TICK: '0',
        HUNT_STARTUPS_PER_TICK: 'many',
        INBOUND_PARSE_MAX_BYTES: '1',
        DIRECTORY_TTL_SECONDS: '999999',
        LOG_LEVEL: 'verbose',
        MAILER: 'smtp',
        APP_ORIGIN: 'not a url',
      }),
    )
    expect(config.dailySendCapDefault).toBe(100)
    expect(config.sendPerTick).toBe(1)
    expect(config.huntStartupsPerTick).toBe(2)
    expect(config.inboundParseMaxBytes).toBe(65_536)
    expect(config.directoryTtlMs).toBe(86_400_000)
    expect(config.logLevel).toBe('info')
    expect(config.mailerMode).toBe('log')
    expect(config.appOrigin).toBe('https://sales.weaveward.com')
  })

  it('parses origins, sender domains and secrets', () => {
    const config = readConfig(
      testEnv({
        ...UNSET,
        APP_ORIGIN: 'http://localhost:8787',
        EXTRA_ORIGINS: 'http://localhost:5173, bad origin ,https://x.example/',
        SENDER_DOMAINS: 'Weaveward.com, mail.weaveward.com, not a domain',
        MAILER: 'resend',
        RESEND_API_KEY: '  ',
        RESEND_WEBHOOK_SECRET: 'whsec_one whsec_two  nope',
        INBOUND_FORWARD_TO: ' team@example.com ',
      }),
    )
    expect([...config.allowedOrigins]).toEqual([
      'http://localhost:8787',
      'http://localhost:5173',
      'https://x.example',
    ])
    expect(config.senderDomains).toEqual(['weaveward.com', 'mail.weaveward.com'])
    expect(config.mailerMode).toBe('resend')
    expect(config.resendApiKey).toBeNull()
    expect(config.mailerConfigured).toBe(false)
    expect(config.resendWebhookSecrets).toEqual(['whsec_one', 'whsec_two'])
    expect(config.inboundForwardTo).toBe('team@example.com')
  })

  it('treats an explicitly empty sender list as sending disabled', () => {
    expect(readConfig(testEnv({ ...UNSET, SENDER_DOMAINS: '' })).senderDomains).toEqual([])
  })

  it('memoizes per env object', () => {
    const workerEnv = testEnv(UNSET)
    expect(readConfig(workerEnv)).toBe(readConfig(workerEnv))
    expect(readConfig(testEnv(UNSET))).not.toBe(readConfig(workerEnv))
  })
})
