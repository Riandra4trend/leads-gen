import type { Mailer, OutboundEmail, ProviderResult } from '../../src/contracts/mail'

type Rejected = Extract<ProviderResult, { kind: 'rejected' }>
type Unknown = Extract<ProviderResult, { kind: 'unknown' }>

export type FakeMailerStep = ProviderResult | { kind: 'throw'; error: Error }

export type FakeMailer = Mailer & {
  calls: { email: OutboundEmail; idempotencyKey: string }[]
  providerIds: Map<string, string>
}

export function accepted(providerId = ''): ProviderResult {
  return { kind: 'accepted', providerId, quota: { daily: null, monthly: null } }
}

export function rejected(
  failureClass: Rejected['failureClass'],
  httpStatus: number,
  options: Partial<Pick<Rejected, 'code' | 'message' | 'retryAfterMs' | 'quotaScope'>> = {},
): ProviderResult {
  return {
    kind: 'rejected',
    failureClass,
    httpStatus,
    code: options.code ?? null,
    message: options.message ?? `rejected with ${httpStatus}`,
    retryAfterMs: options.retryAfterMs ?? null,
    quotaScope: options.quotaScope ?? null,
  }
}

export function unknownOutcome(
  reason: Unknown['reason'],
  httpStatus: number | null = null,
): ProviderResult {
  return { kind: 'unknown', reason, httpStatus, message: `outcome unknown: ${reason}` }
}

export function throws(message = 'mailer exploded'): FakeMailerStep {
  return { kind: 'throw', error: new Error(message) }
}

// Scripted provider: one step per call, then accepted. A key that was accepted before returns the
// original id without a new step, the way Resend answers a repeated Idempotency-Key.
export function fakeMailer(
  script: FakeMailerStep[] = [],
  options: { providerName?: Mailer['providerName']; configured?: boolean } = {},
): FakeMailer {
  const steps = [...script]
  const calls: FakeMailer['calls'] = []
  const providerIds = new Map<string, string>()
  let generated = 0
  return {
    providerName: options.providerName ?? 'Resend',
    isConfigured: () => options.configured ?? true,
    calls,
    providerIds,
    send: async (email, idempotencyKey) => {
      calls.push({ email, idempotencyKey })
      const known = providerIds.get(idempotencyKey)
      if (known !== undefined) return accepted(known)
      const step = steps.shift() ?? accepted()
      if (step.kind === 'throw') throw step.error
      if (step.kind !== 'accepted') return step
      generated += 1
      const providerId = step.providerId || `re_${String(generated).padStart(6, '0')}`
      providerIds.set(idempotencyKey, providerId)
      return { ...step, providerId }
    },
  }
}
