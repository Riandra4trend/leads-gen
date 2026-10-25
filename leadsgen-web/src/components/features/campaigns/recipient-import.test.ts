import { describe, expect, it, vi } from 'vitest'
import type { TRecipientInput, TRecipientUploadResult } from '@/apis/campaigns/types'
import {
  chunkRecipients,
  importCsv,
  importLines,
  importPasted,
  MAX_CAMPAIGN_RECIPIENTS,
  recipientRoom,
  toUploadInputs,
  uploadInChunks,
  type TImportedRecipient,
} from './recipient-import'

function result(partial: Partial<TRecipientUploadResult> = {}): TRecipientUploadResult {
  return { inserted: 0, duplicates: 0, suppressed: 0, invalid: [], total: 0, ...partial }
}

describe('importLines', () => {
  it('reads plain addresses, display names and key=value pairs', () => {
    const imported = importLines(
      [
        'jane@acme.ai',
        'Raj Patel <RAJ@Acme.ai>',
        '  lee@beta.io, company=Beta, Role = "CTO, founder"  ',
        '"Doe, Ann" <ann@gamma.dev>; name=Ann Doe',
      ].join('\n'),
    )
    expect(imported.format).toBe('lines')
    expect(imported.invalid).toEqual([])
    expect(imported.recipients).toEqual([
      { row: 1, email: 'jane@acme.ai', name: null, variables: {} },
      { row: 2, email: 'raj@acme.ai', name: 'Raj Patel', variables: {} },
      {
        row: 3,
        email: 'lee@beta.io',
        name: null,
        variables: { company: 'Beta', role: 'CTO, founder' },
      },
      { row: 4, email: 'ann@gamma.dev', name: 'Ann Doe', variables: {} },
    ])
    expect(imported.variables).toEqual(['company', 'role'])
  })

  it('accepts several addresses on one line and skips blanks and comments', () => {
    const imported = importLines('# team\n\na@x.io, b@y.io; Cy <c@z.io>\n')
    expect(imported.recipients.map((recipient) => recipient.email)).toEqual([
      'a@x.io',
      'b@y.io',
      'c@z.io',
    ])
  })

  it('reports invalid lines with their line number and reason', () => {
    const imported = importLines(
      [
        'jane@acme',
        'company=Acme',
        'Just a name',
        'ok@acme.ai, 2nd=x',
        `big@acme.ai, note=${'x'.repeat(1001)}`,
      ].join('\n'),
    )
    expect(imported.recipients).toEqual([])
    expect(imported.invalid.map(({ row, reason }) => [row, reason])).toEqual([
      [1, 'not a valid email address'],
      [2, 'put the email address before key=value pairs'],
      [3, 'not an email address or key=value'],
      [4, '"2nd" is not a usable variable name'],
      [5, 'the value of note is longer than 1000 characters'],
    ])
    expect(imported.invalid[4].value.length).toBeLessThanOrEqual(121)
  })

  it('refuses variables that would shadow the address or the sender', () => {
    const imported = importLines('a@x.io, email=b@y.io\nc@z.io, sender_name=Bob')
    expect(imported.invalid.map((issue) => issue.reason)).toEqual([
      'the email address cannot also be a variable',
      'sender_name comes from the campaign sender and cannot be set per recipient',
    ])
  })

  it('refuses recipients whose variables take more than 8 KiB, like the server', () => {
    const pairs = Array.from({ length: 10 }, (_, index) => `v${index}=${'x'.repeat(900)}`)
    const imported = importLines(
      [`big@acme.ai, ${pairs.join(', ')}`, `ok@acme.ai, v0=${'x'.repeat(900)}`].join('\n'),
    )
    expect(imported.recipients.map((recipient) => recipient.email)).toEqual(['ok@acme.ai'])
    expect(imported.invalid.map(({ row, reason }) => [row, reason])).toEqual([
      [1, 'the variables take more than 8 KiB'],
    ])
    expect(imported.variables).toEqual(['v0'])
  })

  it('counts case-insensitive duplicates and keeps the first one', () => {
    const imported = importLines('Jane <jane@acme.ai>\nJANE@acme.ai, company=Acme\njane@acme.ai')
    expect(imported.duplicates).toBe(2)
    expect(imported.recipients).toEqual([
      { row: 1, email: 'jane@acme.ai', name: 'Jane', variables: {} },
    ])
  })
})

describe('importCsv', () => {
  it('maps the email and name columns and turns the rest into variables', () => {
    const imported = importCsv(
      '﻿E-mail,Name,Company Name,Team Size\r\njane@acme.ai,Jane Doe,"Acme, Inc.",12\r\nraj@beta.io,,Beta,\r\n',
    )
    expect(imported.error).toBeNull()
    expect(imported.format).toBe('table')
    expect(imported.variables).toEqual(['company_name', 'team_size'])
    expect(imported.recipients).toEqual([
      {
        row: 2,
        email: 'jane@acme.ai',
        name: 'Jane Doe',
        variables: { company_name: 'Acme, Inc.', team_size: '12' },
      },
      { row: 3, email: 'raj@beta.io', name: null, variables: { company_name: 'Beta' } },
    ])
  })

  it('reads semicolon files exported by spreadsheets in many locales', () => {
    const imported = importCsv('email;first_name;revenue\njane@acme.ai;Jane;1,5 jt')
    expect(imported.recipients[0].variables).toEqual({ first_name: 'Jane', revenue: '1,5 jt' })
  })

  it('needs a header row with an email column', () => {
    expect(importCsv('jane@acme.ai,Jane\nraj@beta.io,Raj').error).toBe(
      'The first row must name the columns and include an email column.',
    )
    expect(importCsv('').recipients).toEqual([])
  })

  it('ignores unusable, reserved and repeated columns with a warning', () => {
    const imported = importCsv(
      'email,2024,sender_email,Company,company,Name,name,,\njane@acme.ai,x,y,Acme,Other,Jane,J,,',
    )
    expect(imported.variables).toEqual(['company'])
    expect(imported.recipients[0]).toMatchObject({ name: 'Jane', variables: { company: 'Acme' } })
    expect(imported.warnings).toEqual([
      'Column 2 ("2024") is ignored. Name columns with letters, numbers and underscores.',
      'Column "sender_email" is ignored because sender_email comes from the campaign sender and cannot be set per recipient.',
      'Column "company" is ignored because another column is also named company.',
      'Column "name" is ignored because another column is also named name.',
    ])
  })

  it('rejects files with more than 30 variable columns', () => {
    const headers = ['email', ...Array.from({ length: 31 }, (_, index) => `v${index}`)]
    expect(importCsv(`${headers.join(',')}\njane@acme.ai`).error).toBe(
      'Use at most 30 variable columns. This file has 31.',
    )
  })

  it('refuses rows whose variables take more than 8 KiB, like the server', () => {
    const headers = ['email', ...Array.from({ length: 9 }, (_, index) => `col${index}`)]
    const wide = ['wide@acme.ai', ...headers.slice(1).map(() => 'y'.repeat(1000))]
    const imported = importCsv(`${headers.join(',')}\n${wide.join(',')}\nok@acme.ai,short`)
    expect(imported.recipients.map((recipient) => recipient.email)).toEqual(['ok@acme.ai'])
    expect(imported.invalid).toEqual([
      { row: 2, value: 'wide@acme.ai', reason: 'the variables take more than 8 KiB' },
    ])
  })

  it('reports bad rows, including rows shifted by an unquoted comma', () => {
    const imported = importCsv(
      'email,company\nnot-an-email,Acme\n,Beta\nlee@beta.io,Beta, Inc.\n\nok@acme.ai,Acme',
    )
    expect(imported.recipients.map((recipient) => recipient.email)).toEqual(['ok@acme.ai'])
    expect(imported.invalid).toEqual([
      { row: 2, value: 'not-an-email', reason: 'not a valid email address' },
      { row: 3, value: ', Beta', reason: 'the email cell is empty' },
      { row: 4, value: 'lee@beta.io', reason: 'the row has 3 values but the header has 2 columns' },
    ])
  })
})

describe('importPasted', () => {
  it('treats pasted spreadsheet cells with a header as a table', () => {
    const imported = importPasted('Email\tFirst name\njane@acme.ai\tJane\n')
    expect(imported.format).toBe('table')
    expect(imported.recipients[0]).toMatchObject({
      email: 'jane@acme.ai',
      variables: { first_name: 'Jane' },
    })
  })

  it('falls back to one recipient per line without a header', () => {
    expect(importPasted('jane@acme.ai, company=Acme').format).toBe('lines')
    expect(importPasted('   ').recipients).toEqual([])
  })
})

describe('uploading', () => {
  const recipients: TImportedRecipient[] = [
    { row: 1, email: 'user0@acme.ai', name: 'Ann', variables: {} },
    { row: 2, email: 'user1@acme.ai', name: null, variables: { company: 'Acme' } },
    { row: 3, email: 'user2@acme.ai', name: null, variables: {} },
  ]

  it('sends only the fields a recipient has', () => {
    expect(toUploadInputs(recipients)).toEqual([
      { email: 'user0@acme.ai', name: 'Ann' },
      { email: 'user1@acme.ai', variables: { company: 'Acme' } },
      { email: 'user2@acme.ai' },
    ])
  })

  it('chunks by count and by request size', () => {
    const inputs: TRecipientInput[] = Array.from({ length: 1201 }, (_, index) => ({
      email: `u${index}@acme.ai`,
    }))
    expect(chunkRecipients(inputs).map((chunk) => chunk.length)).toEqual([500, 500, 201])
    const heavy: TRecipientInput[] = Array.from({ length: 4 }, (_, index) => ({
      email: `h${index}@acme.ai`,
      variables: { note: 'x'.repeat(400) },
    }))
    expect(chunkRecipients(heavy, 500, 1000).map((chunk) => chunk.length)).toEqual([2, 2])
    expect(chunkRecipients([])).toEqual([])
  })

  it('computes how many more recipients fit', () => {
    expect(recipientRoom('append', 120)).toBe(380)
    expect(recipientRoom('append', 600)).toBe(0)
    expect(recipientRoom('replace', 480)).toBe(MAX_CAMPAIGN_RECIPIENTS)
  })

  it('replaces with the first chunk, appends the rest and adds up the results', async () => {
    const upload = vi
      .fn()
      .mockResolvedValueOnce(
        result({
          inserted: 1,
          duplicates: 1,
          invalid: [{ index: 0, email: 'x', reason: 'bad' }],
          total: 1,
        }),
      )
      .mockResolvedValueOnce(
        result({
          inserted: 1,
          suppressed: 1,
          invalid: [{ index: 1, email: 'y', reason: 'bad' }],
          total: 3,
        }),
      )
    const chunks = [
      [{ email: 'a@x.io' }, { email: 'b@x.io' }],
      [{ email: 'c@x.io' }, { email: 'd@x.io' }],
    ]
    const outcome = await uploadInChunks(chunks, 'replace', upload)
    expect(upload.mock.calls.map(([mode]) => mode)).toEqual(['replace', 'append'])
    expect(outcome).toEqual({
      result: {
        inserted: 2,
        duplicates: 1,
        suppressed: 1,
        invalid: [
          { index: 0, email: 'x', reason: 'bad' },
          { index: 3, email: 'y', reason: 'bad' },
        ],
        total: 3,
      },
      uploaded: 4,
      failed: 0,
      error: null,
    })
  })

  it('stops at the first failed chunk and reports what was stored', async () => {
    const failure = new Error('network down')
    const upload = vi
      .fn()
      .mockResolvedValueOnce(result({ inserted: 2, total: 2 }))
      .mockRejectedValueOnce(failure)
    const outcome = await uploadInChunks(
      [[{ email: 'a@x.io' }, { email: 'b@x.io' }], [{ email: 'c@x.io' }], [{ email: 'd@x.io' }]],
      'append',
      upload,
    )
    expect(upload).toHaveBeenCalledTimes(2)
    expect(outcome).toMatchObject({ uploaded: 2, failed: 2, error: failure })
    expect(outcome.result.inserted).toBe(2)
  })
})
