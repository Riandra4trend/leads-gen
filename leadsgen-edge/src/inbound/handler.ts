import type { Deps } from '../deps'
import { errorMessage } from '../lib/errors'
import {
  bodiesOf,
  clip,
  headerFields,
  INBOUND_LIMITS,
  parseMime,
  threadingIds,
  threadKeyFor,
  type HeaderFields,
} from './parse'
import {
  markParseFailed,
  recordForward,
  storeHeaders,
  storeParsed,
  type ForwardResult,
  type StoredRow,
} from './store'

// Thrown only when the mail was neither stored nor forwarded, so the sending server retries (8.2).
export class InboundDeliveryError extends Error {
  override name = 'InboundDeliveryError'
}

// The documented canBeForwarded flag is missing from the generated runtime types; absent means forwardable.
function canBeForwarded(message: ForwardableEmailMessage): boolean {
  return (
    (message as ForwardableEmailMessage & { canBeForwarded?: boolean }).canBeForwarded !== false
  )
}

function safeHeaderFields(message: ForwardableEmailMessage): HeaderFields {
  try {
    return headerFields(message)
  } catch {
    return {
      envelopeFrom: clip(message.from, INBOUND_LIMITS.envelopeFrom),
      envelopeTo: clip(message.to.trim().toLowerCase(), INBOUND_LIMITS.envelopeTo),
      fromAddress: null,
      fromName: null,
      replyTo: null,
      to: [],
      cc: [],
      subject: '',
      dateHeader: null,
      messageId: null,
      inReplyTo: null,
      references: [],
      rootReference: null,
      authResults: null,
    }
  }
}

// Reading the stream is I/O, not CPU; a failure leaves the copy headers-only.
async function readRaw(
  message: ForwardableEmailMessage,
  deps: Deps,
  inboundId: string,
): Promise<Uint8Array | null> {
  try {
    return new Uint8Array(await new Response(message.raw).arrayBuffer())
  } catch (error) {
    deps.log.warn('inbound.raw_unreadable', { inbound_id: inboundId, error })
    return null
  }
}

async function forwardCopy(
  message: ForwardableEmailMessage,
  deps: Deps,
  inboundId: string,
): Promise<ForwardResult> {
  const forwardTo = deps.config.inboundForwardTo
  if (forwardTo === null) return { status: 'not_configured', error: null }
  if (!canBeForwarded(message)) return { status: 'not_forwardable', error: null }
  try {
    // Only X- headers may be added to a forwarded message.
    await message.forward(forwardTo, new Headers({ 'X-Leadsgen-Inbound-Id': inboundId }))
    return { status: 'forwarded', error: null }
  } catch (error) {
    return {
      status: 'failed',
      error: clip(errorMessage(error) || 'forward failed', INBOUND_LIMITS.error),
    }
  }
}

async function parseAndStore(
  deps: Deps,
  inboundId: string,
  raw: Uint8Array,
  now: number,
): Promise<'parsed' | 'failed'> {
  try {
    const email = await parseMime(raw)
    await storeParsed(deps, inboundId, bodiesOf(email), email.attachments.length, now)
    return 'parsed'
  } catch (error) {
    deps.log.error('inbound.parse_failed', { inbound_id: inboundId, error })
    await markParseFailed(deps, inboundId, error)
    return 'failed'
  }
}

// email() (DESIGN 8): store a headers-only copy, forward, then parse. Storage and parsing can never undo
// a forward, setReject is never called, and only a mail that was neither stored nor forwarded throws.
export async function handleInboundEmail(
  message: ForwardableEmailMessage,
  deps: Deps,
  ctx: ExecutionContext,
): Promise<void> {
  void ctx
  const { log } = deps
  const id = deps.ids.newId('inb')
  const now = deps.clock.now()
  let stored: StoredRow | null = null
  let forward: ForwardResult | null = null
  try {
    const fields = safeHeaderFields(message)
    const raw =
      message.rawSize <= deps.config.inboundParseMaxBytes ? await readRaw(message, deps, id) : null
    stored = await storeHeaders(
      deps,
      { id, now, fields, threadKey: threadKeyFor(fields, id), rawSize: message.rawSize },
      raw === null ? 'headers_only' : 'pending',
    )
    forward = await forwardCopy(message, deps, stored?.id ?? id)
    if (forward.status === 'failed') {
      log.error('inbound.forward_failed', { inbound_id: stored?.id ?? id, error: forward.error })
    }
    if (stored === null) {
      if (forward.status === 'forwarded') {
        log.error('inbound.store_failed', { inbound_id: id, from: message.from, to: message.to })
        return
      }
      log.error('inbound.store_failed', {
        inbound_id: id,
        forward_status: forward.status,
        to: message.to,
      })
      throw new InboundDeliveryError(
        `inbound mail was neither stored nor forwarded (${forward.status})`,
      )
    }
    try {
      await recordForward(deps, stored, forward, {
        fields,
        rawSize: message.rawSize,
        threadingIds: threadingIds(fields),
        now,
      })
    } catch (error) {
      log.error('inbound.store_failed', { inbound_id: stored.id, step: 'forward_status', error })
    }
    const parseStatus =
      raw === null
        ? 'headers_only'
        : stored.duplicate
          ? 'duplicate'
          : await parseAndStore(deps, stored.id, raw, now)
    log.info('inbound.received', {
      inbound_id: stored.id,
      raw_size: message.rawSize,
      parse_status: parseStatus,
      forward_status: forward.status,
      to: message.to,
    })
  } catch (error) {
    if (error instanceof InboundDeliveryError) throw error
    log.error('inbound.unexpected', { inbound_id: id, error })
    if (stored === null && forward?.status !== 'forwarded') {
      throw new InboundDeliveryError('inbound mail was neither stored nor forwarded')
    }
  }
}
