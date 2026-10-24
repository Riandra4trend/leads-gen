import type { Deps } from '../deps'

// The documented canBeForwarded flag is missing from the generated runtime types; absent means forwardable.
function canBeForwarded(message: ForwardableEmailMessage): boolean {
  return (
    (message as ForwardableEmailMessage & { canBeForwarded?: boolean }).canBeForwarded !== false
  )
}

export async function handleInboundEmail(
  message: ForwardableEmailMessage,
  deps: Deps,
  ctx: ExecutionContext,
): Promise<void> {
  void ctx
  const forwardTo = deps.config.inboundForwardTo
  if (forwardTo === null) {
    deps.log.error('inbound.forward_failed', { reason: 'not_configured', to: message.to })
    throw new Error('inbound mail can be neither stored nor forwarded yet')
  }
  if (!canBeForwarded(message)) {
    deps.log.warn('inbound.forward_failed', { reason: 'not_forwardable', to: message.to })
    return
  }
  await message.forward(forwardTo)
}
