import type { KindHooks, SendHooks } from '../contracts/mail'

const noHooks: KindHooks = { onSent: () => [], onFailed: () => [], onCanceled: () => [] }

export function mailSendHooks(): Pick<SendHooks, 'compose' | 'reply' | 'campaign' | 'test'> {
  return { compose: noHooks, reply: noHooks, campaign: noHooks, test: noHooks }
}
