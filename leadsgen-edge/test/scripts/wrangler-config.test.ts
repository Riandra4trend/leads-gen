import { describe, expect, it } from 'vitest'
import { findString, parseJsonc } from '../../scripts/lib/jsonc.mts'
import {
  D1_PLACEHOLDER,
  KV_PLACEHOLDER,
  RESOURCE_SLOTS,
  SLOT_ORDER,
  isPlaceholder,
  parseSenderDomains,
  readWranglerSummary,
  writeResourceIds,
} from '../../scripts/lib/wrangler-config.mts'
import committedConfig from '../../wrangler.jsonc?raw'

const IDS = {
  d1: '4f1c2b3a-1111-4222-8333-944455556666',
  d1Preview: '0a0b0c0d-1111-4222-8333-944455556666',
  kv: '0123456789abcdef0123456789abcdef',
  kvPreview: 'fedcba9876543210fedcba9876543210',
}

// Same layout as wrangler.jsonc, with the traps a naive rewrite would fall into: comments that quote
// keys, "//" inside a string and identical placeholders in production and previews.
const SAMPLE = `{
  "name": "leadsgen-edge",
  "vars": { "APP_ORIGIN": "https://sales.weaveward.com", "SENDER_DOMAINS": "weaveward.com, Example.org" },
  // "database_id": "${D1_PLACEHOLDER}" in a comment must stay as it is.
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "leadsgen",
      /* block comment */ "database_id": "${D1_PLACEHOLDER}",
      "migrations_dir": "migrations"
    }
  ],
  "kv_namespaces": [{ "binding": "FILES", "id": "${KV_PLACEHOLDER}" }],
  "previews": {
    "d1_databases": [
      { "binding": "DB", "database_name": "leadsgen-preview", "database_id": "${D1_PLACEHOLDER}" }
    ],
    "kv_namespaces": [{ "binding": "FILES", "id": "${KV_PLACEHOLDER}" }]
  }
  // Never add a top-level "addresses" key.
}
`

describe('parseJsonc', () => {
  it('skips comments, keeps "//" inside strings and records string positions', () => {
    const document = parseJsonc(SAMPLE)
    const origin = findString(document, ['vars', 'APP_ORIGIN'])
    expect(origin?.value).toBe('https://sales.weaveward.com')
    expect(SAMPLE.slice(origin?.start, origin?.end)).toBe('"https://sales.weaveward.com"')
    expect(findString(document, ['previews', 'kv_namespaces', 0, 'id'])?.value).toBe(KV_PLACEHOLDER)
  })

  it('accepts trailing commas and rejects broken documents', () => {
    expect(parseJsonc('{ "a": [1, 2,], }').value).toEqual({ a: [1, 2] })
    expect(() => parseJsonc('{ "a": 1 ')).toThrow(SyntaxError)
    expect(() => parseJsonc('{ "a": "b" } extra')).toThrow(SyntaxError)
    expect(() => parseJsonc('{ /* open')).toThrow(SyntaxError)
  })
})

describe('readWranglerSummary', () => {
  it('reads names, ids and the sender allowlist', () => {
    expect(readWranglerSummary(SAMPLE)).toEqual({
      workerName: 'leadsgen-edge',
      databaseName: 'leadsgen',
      previewDatabaseName: 'leadsgen-preview',
      ids: {
        d1: D1_PLACEHOLDER,
        d1Preview: D1_PLACEHOLDER,
        kv: KV_PLACEHOLDER,
        kvPreview: KV_PLACEHOLDER,
      },
      senderDomains: ['weaveward.com', 'example.org'],
      hasAddressesKey: false,
    })
  })

  it('stays compatible with the committed wrangler.jsonc, before and after the real ids land', () => {
    const summary = readWranglerSummary(committedConfig)
    expect(summary).toMatchObject({
      workerName: 'leadsgen-edge',
      databaseName: 'leadsgen',
      previewDatabaseName: 'leadsgen-preview',
      senderDomains: ['weaveward.com'],
      hasAddressesKey: false,
    })
    for (const slot of SLOT_ORDER) {
      const id = summary.ids[slot]
      expect(isPlaceholder(slot, id) || RESOURCE_SLOTS[slot].format.test(id)).toBe(true)
    }
  })

  it('flags a top-level addresses key and a moved binding', () => {
    const withAddresses = SAMPLE.replace('"name":', '"addresses": [],\n  "name":')
    expect(readWranglerSummary(withAddresses).hasAddressesKey).toBe(true)
    expect(() =>
      readWranglerSummary(SAMPLE.replace('"binding": "FILES"', '"binding": "OTHER"')),
    ).toThrow(/expected binding FILES/)
  })
})

describe('parseSenderDomains', () => {
  it('mirrors readConfig: unset means weaveward.com and an empty value disables sending', () => {
    expect(parseSenderDomains(undefined)).toEqual(['weaveward.com'])
    expect(parseSenderDomains('')).toEqual([])
    expect(parseSenderDomains(' A.com , ,b.org ')).toEqual(['a.com', 'b.org'])
  })
})

describe('writeResourceIds', () => {
  it('replaces exactly the four placeholders and keeps every other byte', () => {
    const { text, changes } = writeResourceIds(SAMPLE, IDS)
    expect(readWranglerSummary(text).ids).toEqual(IDS)
    expect(changes.map((change) => [change.slot, change.line])).toEqual([
      ['d1', 9],
      ['d1Preview', 16],
      ['kv', 13],
      ['kvPreview', 18],
    ])
    expect(changes[0]).toMatchObject({
      before: `/* block comment */ "database_id": "${D1_PLACEHOLDER}",`,
      after: `/* block comment */ "database_id": "${IDS.d1}",`,
    })
    let restored = text
    for (const slot of SLOT_ORDER) {
      restored = restored.replace(IDS[slot], RESOURCE_SLOTS[slot].placeholder)
    }
    expect(restored).toBe(SAMPLE)
    expect(text).toContain(`// "database_id": "${D1_PLACEHOLDER}" in a comment must stay as it is.`)
  })

  it('is idempotent and can fill one slot at a time', () => {
    const once = writeResourceIds(SAMPLE, { kv: IDS.kv })
    expect(once.changes).toHaveLength(1)
    expect(readWranglerSummary(once.text).ids.kvPreview).toBe(KV_PLACEHOLDER)
    const again = writeResourceIds(once.text, { kv: IDS.kv })
    expect(again).toEqual({ text: once.text, changes: [] })
  })

  it('never overwrites a different real id and rejects malformed ids', () => {
    const filled = writeResourceIds(SAMPLE, IDS).text
    expect(() => writeResourceIds(filled, { d1: '99999999-1111-4222-8333-944455556666' })).toThrow(
      /refusing to overwrite/,
    )
    expect(() => writeResourceIds(SAMPLE, { kv: 'not-an-id' })).toThrow(/not a valid id/)
    expect(() => writeResourceIds(SAMPLE, { d1: IDS.kv })).toThrow(/not a valid id/)
  })
})
