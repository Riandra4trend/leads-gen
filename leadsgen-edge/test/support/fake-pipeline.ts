import type {
  CreateOutreachResult,
  DispatchOptions,
  MessageState,
  NewOutreachMessage,
  SendOutcome,
  SendPipeline,
} from '../../src/contracts/mail'
import type { Budget } from '../../src/lib/budget'

export type FakeDispatchStep =
  | SendOutcome
  | { state: 'sent' }
  | { state: 'failed'; detail?: string }
  | { state: 'throw'; error: Error }

export type FakePipelineScript = {
  create?: (CreateOutreachResult | null)[]
  dispatch?: FakeDispatchStep[]
  suppressed?: string[]
}

export type FakePipeline = SendPipeline & {
  calls: {
    create: { input: NewOutreachMessage; now: number }[]
    dispatch: { messageId: string; leaseToken: string; options?: DispatchOptions }[]
  }
  states: Map<string, MessageState>
  setState(messageId: string, state: Partial<MessageState>): void
}

function stateFor(outcome: SendOutcome): MessageState {
  switch (outcome.state) {
    case 'sent':
      return { status: 'sent', failureClass: null, lastError: null, providerId: outcome.providerId }
    case 'failed':
      return {
        status: 'failed',
        failureClass: outcome.failureClass,
        lastError: outcome.detail,
        providerId: null,
      }
    case 'queued':
      return {
        status: 'queued',
        failureClass: 'unknown',
        lastError: outcome.detail,
        providerId: null,
      }
    case 'cap_reached':
      return { status: 'draft', failureClass: null, lastError: null, providerId: null }
  }
}

// For workstream A: records outreach creation and dispatch, answers from a script (default: the
// message is created and sent), and keeps a message-state map so hunt steps can poll messageState.
export function fakePipeline(script: FakePipelineScript = {}): FakePipeline {
  const createSteps = [...(script.create ?? [])]
  const dispatchSteps = [...(script.dispatch ?? [])]
  const suppressed = new Set((script.suppressed ?? []).map((address) => address.toLowerCase()))
  const states = new Map<string, MessageState>()
  const calls: FakePipeline['calls'] = { create: [], dispatch: [] }
  let sequence = 0

  return {
    calls,
    states,
    setState: (messageId, state) => {
      const current = states.get(messageId) ?? {
        status: 'sending',
        failureClass: null,
        lastError: null,
        providerId: null,
      }
      states.set(messageId, { ...current, ...state })
    },
    createClaimedOutreach: async (input, now) => {
      calls.create.push({ input, now })
      const step = createSteps.shift() ?? null
      sequence += 1
      const result = step ?? {
        ok: true,
        messageId: input.messageId,
        leaseToken: `lease_${sequence}`,
      }
      if (result.ok) {
        states.set(result.messageId, {
          status: 'sending',
          failureClass: null,
          lastError: null,
          providerId: null,
        })
      }
      return result
    },
    dispatchClaimed: async (messageId: string, leaseToken: string, budget: Budget, options) => {
      void budget
      calls.dispatch.push({ messageId, leaseToken, options })
      const step = dispatchSteps.shift() ?? { state: 'sent' }
      if (step.state === 'throw') throw step.error
      sequence += 1
      let outcome: SendOutcome
      if (step.state === 'sent') {
        outcome = { state: 'sent', messageId, providerId: `re_fake_${sequence}` }
      } else if (step.state === 'failed' && !('failureClass' in step)) {
        outcome = {
          state: 'failed',
          messageId,
          failureClass: 'invalid',
          detail: step.detail ?? 'Resend responded 422 Unprocessable Entity: {}',
        }
      } else {
        outcome = { ...(step as SendOutcome), messageId }
      }
      states.set(messageId, stateFor(outcome))
      return outcome
    },
    messageState: async (messageId) => states.get(messageId) ?? null,
    suppressedAmong: async (addresses) =>
      addresses.filter((address) => {
        const lower = address.toLowerCase()
        return suppressed.has(lower) || suppressed.has(lower.slice(lower.indexOf('@')))
      }),
  }
}
