import type { MessageKind } from '../contracts/mail'

// 7.3: a blast never starves a person's individual message.
export const PRIORITY: Readonly<Record<MessageKind, number>> = {
  test: 70,
  reply: 60,
  outreach: 60,
  compose: 50,
  hunt: 40,
  campaign: 10,
}

// 7.7: six unknown-outcome retries span about an hour, far inside the 24 h idempotency window.
export const DEFAULT_MAX_ATTEMPTS: Readonly<Record<MessageKind, number>> = {
  compose: 6,
  reply: 6,
  campaign: 6,
  test: 4,
  outreach: 4,
  hunt: 4,
}

export const MAX_ATTEMPTS_LIMIT = 40

export const MESSAGE_KINDS = [
  'compose',
  'reply',
  'campaign',
  'test',
  'outreach',
  'hunt',
] as const satisfies readonly MessageKind[]
