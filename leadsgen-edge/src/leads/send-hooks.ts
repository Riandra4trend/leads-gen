import type { KindHooks, SendHooks } from '../contracts/mail'

const noHooks: KindHooks = { onSent: () => [], onFailed: () => [], onCanceled: () => [] }

export function leadsSendHooks(): Pick<SendHooks, 'outreach' | 'hunt'> {
  return { outreach: noHooks, hunt: noHooks }
}
