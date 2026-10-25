import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios'
import { describe, expect, it } from 'vitest'
import type { TIdentity } from '@/apis/identities'
import type { TMessage } from '@/apis/messages'
import { composeSchema, hasPlaceholders, scheduleProblem } from './compose-schema'
import { mergeRecipients } from './recipients-input'
import { sendErrorFrom } from './send-results'
import {
  composeDefaults,
  isBodyEmpty,
  signatureBlock,
  toDraftInput,
  type TComposeValues,
} from './use-compose-form'

const CONFIG = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig

function apiError(status: number, data: unknown): AxiosError {
  return new AxiosError(
    'Request failed',
    'ERR_BAD_REQUEST',
    CONFIG,
    {},
    {
      status,
      statusText: '',
      data,
      headers: {},
      config: CONFIG,
    },
  )
}

const IDENTITY: TIdentity = {
  id: 'idn_1',
  address: 'sales@weaveward.com',
  display_name: 'Weaveward Sales',
  signature: 'Weaveward Sales\nweaveward.com',
  is_default: true,
  created_at: '2026-10-01T00:00:00.000Z',
  updated_at: '2026-10-01T00:00:00.000Z',
}

const VALID: TComposeValues = {
  from_address: 'sales@weaveward.com',
  from_name: 'Weaveward Sales',
  to: ['Jane <jane@acme.ai>'],
  cc: [],
  bcc: [],
  subject: 'Pricing',
  body_text: 'Hi Jane',
  attachments: [],
}

describe('composeSchema', () => {
  const schema = composeSchema(['weaveward.com'])

  function failures(values: TComposeValues): string[] {
    const result = schema.safeParse(values)
    return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'))
  }

  it('accepts a complete message', () => {
    expect(failures(VALID)).toEqual([])
  })

  it('applies the client copy of the sender rule', () => {
    expect(failures({ ...VALID, from_address: 'sales@gmail.com' })).toEqual(['from_address'])
    expect(failures({ ...VALID, from_address: 'postmaster@weaveward.com' })).toEqual([
      'from_address',
    ])
    expect(composeSchema([]).safeParse(VALID).success).toBe(false)
  })

  it('requires a recipient, valid chips, a subject and a body', () => {
    expect(failures({ ...VALID, to: [] })).toEqual(['to'])
    expect(failures({ ...VALID, cc: ['not-an-address'] })).toEqual(['cc'])
    expect(failures({ ...VALID, subject: '   ' })).toEqual(['subject'])
    expect(failures({ ...VALID, body_text: '\n\n' })).toEqual(['body_text'])
  })

  it('limits a message to 10 recipients in total', () => {
    const many = Array.from({ length: 6 }, (_, index) => `r${index}@acme.ai`)
    expect(failures({ ...VALID, to: many, cc: many.slice(0, 4) })).toEqual([])
    expect(failures({ ...VALID, to: many, cc: many.slice(0, 5) })).toEqual(['to'])
  })

  it('limits attachments to 5 files and 10 MB in total', () => {
    const file = (id: string, size: number) => ({
      id,
      filename: `${id}.pdf`,
      content_type: 'application/pdf',
      size_bytes: size,
    })
    const six = Array.from({ length: 6 }, (_, index) => file(`a${index}`, 1000))
    expect(failures({ ...VALID, attachments: six })).toEqual(['attachments'])
    const heavy = [file('a', 6 * 1024 * 1024), file('b', 5 * 1024 * 1024)]
    expect(failures({ ...VALID, attachments: heavy })).toEqual(['attachments'])
  })
})

describe('scheduleProblem', () => {
  const now = new Date('2026-10-25T08:00:00').getTime()

  it('accepts a time between 30 seconds and 90 days ahead', () => {
    expect(scheduleProblem('2026-10-26T08:00', now)).toBeNull()
  })

  it('rejects past, too distant and malformed values', () => {
    expect(scheduleProblem('2026-10-25T07:59', now)).toBe('Pick a time in the future')
    expect(scheduleProblem('2027-02-01T08:00', now)).toBe('Pick a time within the next 90 days')
    expect(scheduleProblem('', now)).toBe('Pick a date and time')
  })
})

describe('hasPlaceholders', () => {
  it('finds leftover template variables', () => {
    expect(hasPlaceholders('Hi {{first_name}}', '')).toBe(true)
    expect(hasPlaceholders('Pricing', 'Thanks, {{ sender_name }}')).toBe(true)
    expect(hasPlaceholders('Pricing {not a placeholder}', 'Hi')).toBe(false)
  })
})

describe('sendErrorFrom', () => {
  it('maps field validation errors', () => {
    const error = apiError(400, {
      error: 'validation failed',
      code: 'validation_failed',
      details: { fields: { 'to.1': 'not a valid address' } },
    })
    expect(sendErrorFrom(error)).toEqual({
      kind: 'fields',
      message: 'validation failed',
      fields: { 'to.1': 'not a valid address' },
    })
  })

  it('maps suppressed recipients, the daily cap and missing configuration', () => {
    expect(
      sendErrorFrom(
        apiError(400, {
          error: 'suppressed',
          code: 'suppressed_recipient',
          details: { addresses: ['jane@acme.ai'] },
        }),
      ),
    ).toMatchObject({ kind: 'suppressed', addresses: ['jane@acme.ai'] })
    expect(
      sendErrorFrom(
        apiError(409, {
          error: 'daily cap reached',
          code: 'daily_cap_reached',
          details: { sent_today: 50, daily_cap: 50, resets_at: '2026-10-26T00:00:00.000Z' },
        }),
      ),
    ).toMatchObject({ kind: 'daily_cap', resetsAt: '2026-10-26T00:00:00.000Z' })
    expect(
      sendErrorFrom(apiError(503, { error: 'Resend is not configured', code: 'not_configured' })),
    ).toEqual({ kind: 'not_configured', message: 'Resend is not configured' })
  })

  it('treats stale versions and state changes as conflicts', () => {
    expect(sendErrorFrom(apiError(409, { error: 'stale', code: 'version_conflict' })).kind).toBe(
      'conflict',
    )
    expect(sendErrorFrom(apiError(409, { error: 'sent', code: 'invalid_state' })).kind).toBe(
      'conflict',
    )
    expect(sendErrorFrom(new Error('offline'))).toEqual({ kind: 'other', message: 'offline' })
  })
})

describe('compose form helpers', () => {
  it('starts a new message from the default identity with its signature', () => {
    const values = composeDefaults(null, [
      { ...IDENTITY, is_default: false, id: 'idn_0' },
      IDENTITY,
    ])
    expect(values.from_address).toBe('sales@weaveward.com')
    expect(values.from_name).toBe('Weaveward Sales')
    expect(values.body_text).toBe(signatureBlock(IDENTITY))
    expect(isBodyEmpty(values.body_text, [IDENTITY])).toBe(true)
  })

  it('loads an existing draft as it is', () => {
    const draft = {
      from_address: 'riandradiva@weaveward.com',
      from_name: null,
      to: ['jane@acme.ai'],
      cc: ['bob@acme.ai'],
      bcc: [],
      subject: 'Re: Pricing',
      body_text: 'Thanks!',
      attachments: [],
    } as unknown as TMessage
    expect(composeDefaults(draft, [IDENTITY])).toEqual({
      from_address: 'riandradiva@weaveward.com',
      from_name: '',
      to: ['jane@acme.ai'],
      cc: ['bob@acme.ai'],
      bcc: [],
      subject: 'Re: Pricing',
      body_text: 'Thanks!',
      attachments: [],
    })
  })

  it('maps form values to the draft input', () => {
    expect(
      toDraftInput({
        ...VALID,
        from_name: '  ',
        attachments: [
          { id: 'att_1', filename: 'a.pdf', content_type: 'application/pdf', size_bytes: 1 },
        ],
      }),
    ).toEqual({
      from_address: 'sales@weaveward.com',
      from_name: null,
      to: ['Jane <jane@acme.ai>'],
      cc: [],
      bcc: [],
      subject: 'Pricing',
      body_text: 'Hi Jane',
      attachment_ids: ['att_1'],
    })
  })

  it('merges recipients without case-insensitive duplicates', () => {
    expect(
      mergeRecipients(['Jane <jane@acme.ai>'], ['JANE@ACME.AI', 'bob@acme.ai', 'bob@acme.ai']),
    ).toEqual(['Jane <jane@acme.ai>', 'bob@acme.ai'])
  })
})
