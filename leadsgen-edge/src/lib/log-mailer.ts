import type { Mailer, OutboundEmail, ProviderResult } from '../contracts/mail'
import { domainOf } from './email-address'
import type { Ids } from './ids'
import { createLogger, type Logger } from './log'

const MAX_REMEMBERED_KEYS = 1000
const providerIdsByKey = new Map<string, string>()

function remember(idempotencyKey: string, providerId: string): void {
  providerIdsByKey.set(idempotencyKey, providerId)
  if (providerIdsByKey.size > MAX_REMEMBERED_KEYS) {
    const oldest = providerIdsByKey.keys().next().value
    if (oldest !== undefined) providerIdsByKey.delete(oldest)
  }
}

function recipientDomains(email: OutboundEmail): string[] {
  return [...new Set([...email.to, ...email.cc, ...email.bcc].map(domainOf))]
}

export function createLogMailer(ids: Ids, log: Logger = createLogger('info')): Mailer {
  return {
    providerName: 'Log',
    isConfigured: () => true,
    send: async (email, idempotencyKey): Promise<ProviderResult> => {
      const providerId =
        providerIdsByKey.get(idempotencyKey) ?? ids.newId('msg').replace(/^msg_/, 'log_')
      remember(idempotencyKey, providerId)
      log.info('mail.logged', {
        idempotency_key: idempotencyKey,
        provider_id: providerId,
        recipient_domains: recipientDomains(email),
        subject_length: email.subject.length,
        attachments: email.attachments.length,
      })
      return { kind: 'accepted', providerId, quota: { daily: null, monthly: null } }
    },
  }
}
