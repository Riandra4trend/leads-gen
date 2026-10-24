import type { SendHooks, SendPipeline } from '../contracts/mail'
import type { BaseDeps } from '../deps'
import { ApiError } from '../lib/errors'

export function createSendPipeline(deps: BaseDeps, hooks: SendHooks): SendPipeline {
  void deps
  void hooks
  return {
    createClaimedOutreach: async () => ({ ok: false, reason: 'cap_reached' }),
    dispatchClaimed: async () => {
      throw new ApiError(503, 'not_configured', 'sending is not available yet')
    },
    messageState: async () => null,
    suppressedAmong: async () => [],
  }
}
