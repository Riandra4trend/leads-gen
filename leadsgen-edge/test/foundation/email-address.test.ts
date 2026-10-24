import { describe, expect, it } from 'vitest'
import {
  domainOf,
  formatFrom,
  isAllowedSender,
  isEmailAddress,
  normalizeAddress,
  parseAddress,
  RESERVED_LOCAL_PARTS,
} from '../../src/lib/email-address'

describe('email addresses', () => {
  it('ports the Rust isEmailAddress rule', () => {
    expect(isEmailAddress('ceo@beta.com')).toBe(true)
    expect(isEmailAddress('a@b.co')).toBe(true)
    expect(isEmailAddress('a@b@c.com')).toBe(true)
    expect(isEmailAddress('not-an-email')).toBe(false)
    expect(isEmailAddress('@beta.com')).toBe(false)
    expect(isEmailAddress('ceo@beta')).toBe(false)
    expect(isEmailAddress('ceo@.beta.com')).toBe(false)
    expect(isEmailAddress('ceo@beta.com.')).toBe(false)
    expect(isEmailAddress(' ceo@beta.com')).toBe(false)
    expect(isEmailAddress('ceo@be ta.com')).toBe(false)
  })

  it('parses bare and named addresses', () => {
    expect(parseAddress('jane@acme.ai')).toEqual({ name: null, address: 'jane@acme.ai' })
    expect(parseAddress('Jane Doe <jane@acme.ai>')).toEqual({
      name: 'Jane Doe',
      address: 'jane@acme.ai',
    })
    expect(parseAddress('"Doe, Jane" <jane@acme.ai>')).toEqual({
      name: 'Doe, Jane',
      address: 'jane@acme.ai',
    })
    expect(parseAddress('<jane@acme.ai>')).toEqual({ name: null, address: 'jane@acme.ai' })
    expect(parseAddress('Jane <not an address>')).toBeNull()
  })

  it('normalizes addresses and extracts the domain', () => {
    expect(normalizeAddress('  Jane@Acme.AI ')).toBe('jane@acme.ai')
    expect(domainOf('jane@Acme.ai')).toBe('acme.ai')
  })

  it('formats From like Rust and quotes unusual names', () => {
    expect(formatFrom('Riandra Diva', 'riandradiva@weaveward.com')).toBe(
      'Riandra Diva <riandradiva@weaveward.com>',
    )
    expect(formatFrom('Your Name', 'hello@yourdomain.com')).toBe('Your Name <hello@yourdomain.com>')
    expect(formatFrom('  ', 'sales@weaveward.com')).toBe('sales@weaveward.com')
    expect(formatFrom(null, 'sales@weaveward.com')).toBe('sales@weaveward.com')
    expect(formatFrom('Riandra', '')).toBe('')
    expect(formatFrom('Diva, Riandra', 'r@weaveward.com')).toBe('"Diva, Riandra" <r@weaveward.com>')
    expect(formatFrom('A "B" C', 'r@weaveward.com')).toBe('"A \\"B\\" C" <r@weaveward.com>')
    expect(formatFrom("O'Neil Smith-Jones Jr.", 'r@weaveward.com')).toBe(
      "O'Neil Smith-Jones Jr. <r@weaveward.com>",
    )
  })

  it('applies the sender rule', () => {
    const domains = ['weaveward.com']
    expect(isAllowedSender('sales@weaveward.com', domains)).toBe(true)
    expect(isAllowedSender('riandra.diva+deals@weaveward.com', domains)).toBe(true)
    expect(isAllowedSender('a@weaveward.com', domains)).toBe(true)
    expect(isAllowedSender('Sales@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('sales@other.com', domains)).toBe(false)
    expect(isAllowedSender('sales@sub.weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('.sales@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('sales.@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender(`${'a'.repeat(65)}@weaveward.com`, domains)).toBe(false)
    expect(isAllowedSender('a@b@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('sales@weaveward.com', [])).toBe(false)
    for (const local of RESERVED_LOCAL_PARTS) {
      expect(isAllowedSender(`${local}@weaveward.com`, domains)).toBe(false)
    }
  })
})
