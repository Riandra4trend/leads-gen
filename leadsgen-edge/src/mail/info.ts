import type { MailInfo, MessageKind } from '../contracts/mail'
import type { BaseDeps } from '../deps'
import { nextUtcMidnight, utcDay } from '../lib/time'

const ZERO_BY_KIND: Record<MessageKind, number> = {
  compose: 0,
  reply: 0,
  campaign: 0,
  test: 0,
  outreach: 0,
  hunt: 0,
}

export function createMailInfo(deps: BaseDeps): MailInfo {
  return {
    quota: async (now) => {
      const cap = deps.config.dailySendCapDefault
      return {
        day: utcDay(now),
        sentToday: 0,
        dailyCap: cap,
        remaining: cap,
        byKind: { ...ZERO_BY_KIND },
        outreachSentToday: 0,
        resetsAt: nextUtcMidnight(now),
        pausedUntil: null,
        pauseReason: null,
        providerDetail: null,
      }
    },
    identities: async () => [],
  }
}
