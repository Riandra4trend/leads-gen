import type { MailInfo } from '../contracts/mail'
import type { BaseDeps } from '../deps'
import { listIdentityOptions } from './identities'
import { loadQuota } from './quota'

export function createMailInfo(deps: BaseDeps): MailInfo {
  return {
    quota: async (now) => {
      const snapshot = await loadQuota(deps, now)
      return {
        day: snapshot.day,
        sentToday: snapshot.sentToday,
        dailyCap: snapshot.dailyCap,
        remaining: snapshot.remaining,
        byKind: snapshot.byKind,
        outreachSentToday: snapshot.outreachSentToday,
        resetsAt: snapshot.resetsAt,
        pausedUntil: snapshot.pausedUntil,
        pauseReason: snapshot.pauseReason,
        providerDetail: snapshot.providerDetail,
      }
    },
    identities: () => listIdentityOptions(deps.db),
  }
}
