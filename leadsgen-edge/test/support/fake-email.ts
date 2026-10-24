import { vi, type Mock } from 'vitest'

export type FakeEmailMessage = ForwardableEmailMessage & {
  canBeForwarded: boolean
  forward: Mock<(rcptTo: string, headers?: Headers) => Promise<EmailSendResult>>
  setReject: Mock<(reason: string) => void>
  reply: Mock<(message: EmailMessage) => Promise<EmailSendResult>>
}

function headersFromMime(raw: string): Headers {
  const headers = new Headers()
  const head = raw.split(/\r?\n\r?\n/, 1)[0] ?? ''
  const unfolded = head.replace(/\r?\n[ \t]+/g, ' ')
  for (const line of unfolded.split(/\r?\n/)) {
    const separator = line.indexOf(':')
    if (separator > 0)
      headers.append(line.slice(0, separator).trim(), line.slice(separator + 1).trim())
  }
  return headers
}

export function fakeEmailMessage(options: {
  raw: string | Uint8Array
  from?: string
  to?: string
  headers?: Record<string, string>
  canBeForwarded?: boolean
  forwardImpl?: (rcptTo: string, headers?: Headers) => Promise<EmailSendResult>
}): FakeEmailMessage {
  const bytes =
    typeof options.raw === 'string' ? new TextEncoder().encode(options.raw) : options.raw
  const text = typeof options.raw === 'string' ? options.raw : new TextDecoder().decode(options.raw)
  const headers =
    options.headers === undefined ? headersFromMime(text) : new Headers(options.headers)
  const forwardImpl =
    options.forwardImpl ?? (async () => ({ messageId: '<forwarded@example.com>' }))
  return {
    from: options.from ?? 'sender@example.com',
    to: options.to ?? 'sales@weaveward.com',
    headers,
    raw: new Response(bytes).body as ReadableStream<Uint8Array>,
    rawSize: bytes.byteLength,
    canBeForwarded: options.canBeForwarded ?? true,
    forward: vi.fn(forwardImpl),
    setReject: vi.fn(),
    reply: vi.fn(async () => ({ messageId: '<reply@example.com>' })),
  } as FakeEmailMessage
}
