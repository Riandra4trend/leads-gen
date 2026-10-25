import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import {
  sqlInteger,
  sqlNullableString,
  sqlNullableText,
  sqlString,
  sqlText,
} from '../../scripts/lib/sql-literal.mts'

async function roundTrip(literal: string): Promise<unknown> {
  const row = await env.DB.prepare(`SELECT ${literal} AS value`).first<{ value: unknown }>()
  return row?.value
}

describe('sql literals', () => {
  it('doubles single quotes', async () => {
    expect(sqlString("O'Brien")).toBe("'O''Brien'")
    expect(sqlString("''")).toBe("''''''")
    expect(await roundTrip(sqlString("it's 'quoted'"))).toBe("it's 'quoted'")
  })

  it('rejects NUL and every control character', () => {
    for (const value of [
      'a\u0000b',
      'line\nbreak',
      'tab\there',
      'cr\r',
      'escape\u001b',
      'del\u007f',
    ]) {
      expect(() => sqlString(value)).toThrow(RangeError)
    }
  })

  it('keeps unicode in plain string literals', async () => {
    expect(await roundTrip(sqlString('Riandra Diva · Jakarta'))).toBe('Riandra Diva · Jakarta')
  })

  it('writes NULL for missing values', () => {
    expect(sqlNullableString(null)).toBe('NULL')
    expect(sqlNullableText(null)).toBe('NULL')
    expect(sqlNullableString('x')).toBe("'x'")
  })

  it('accepts only safe integers', () => {
    expect(sqlInteger(0)).toBe('0')
    expect(sqlInteger(-42)).toBe('-42')
    expect(sqlInteger(1_767_225_600_000)).toBe('1767225600000')
    for (const value of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => sqlInteger(value)).toThrow(RangeError)
    }
  })

  it('carries free text as a UTF-8 blob that D1 reads back unchanged', async () => {
    const samples = [
      '',
      'Hi {{founder_first_name}},\n\nSaw {{company_name}}.\r\n',
      'Quotes \' and " and ; and -- and /* */',
      'BEGIN TRANSACTION; COMMIT;',
      'Unicode: Ünïcødé, 日本語, emoji 🚀',
      '\t indented',
    ]
    for (const sample of samples) {
      const literal = sqlText(sample)
      expect(literal).toMatch(/^CAST\(X'[0-9a-f]*' AS TEXT\)$/)
      expect(await roundTrip(literal)).toBe(sample)
    }
  })

  it('rejects NUL in free text', () => {
    expect(() => sqlText('a\u0000b')).toThrow(RangeError)
  })
})
