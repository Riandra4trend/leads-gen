import type { IdentityOption, MailInfo, MessageKind, QuotaUsage } from '../../src/contracts/mail'
import { nextUtcMidnight, utcDay } from '../../src/lib/time'

const ZERO_BY_KIND: Record<MessageKind, number> = {
  compose: 0,
  reply: 0,
  campaign: 0,
  test: 0,
  outreach: 0,
  hunt: 0,
}

export const DEFAULT_IDENTITIES: IdentityOption[] = [
  {
    id: 'idn_000001',
    address: 'sales@weaveward.com',
    display_name: 'Weaveward Sales',
    is_default: true,
  },
]

export function fakeMailInfo(
  values: { quota?: Partial<QuotaUsage>; identities?: IdentityOption[] } = {},
): MailInfo {
  return {
    quota: async (now) => ({
      day: utcDay(now),
      sentToday: 12,
      dailyCap: 50,
      remaining: 38,
      byKind: { ...ZERO_BY_KIND, compose: 7, outreach: 5 },
      outreachSentToday: 5,
      resetsAt: nextUtcMidnight(now),
      pausedUntil: null,
      pauseReason: null,
      providerDetail: null,
      ...values.quota,
    }),
    identities: async () => values.identities ?? DEFAULT_IDENTITIES,
  }
}
