import { describe, expect, it } from 'vitest'
import { bareAddress, isAllowedSender, parseAddress, splitAddressList } from './index'

describe('isAllowedSender', () => {
  const domains = ['weaveward.com']

  it('accepts lowercase local parts on a sender domain', () => {
    expect(isAllowedSender('sales@weaveward.com', domains)).toBe(true)
    expect(isAllowedSender('riandra.diva+news@weaveward.com', domains)).toBe(true)
    expect(isAllowedSender('a@weaveward.com', domains)).toBe(true)
  })

  it('rejects other domains, uppercase and malformed local parts', () => {
    expect(isAllowedSender('sales@gmail.com', domains)).toBe(false)
    expect(isAllowedSender('Sales@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('.sales@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('sales.@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('sales@@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender(' sales@weaveward.com', domains)).toBe(false)
  })

  it('rejects reserved local parts and an empty domain list', () => {
    expect(isAllowedSender('postmaster@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('no-reply@weaveward.com', domains)).toBe(false)
    expect(isAllowedSender('sales@weaveward.com', [])).toBe(false)
  })
})

describe('parseAddress', () => {
  it('reads bare and named addresses', () => {
    expect(parseAddress('jane@acme.ai')).toEqual({ name: null, address: 'jane@acme.ai' })
    expect(parseAddress('Jane Doe <jane@acme.ai>')).toEqual({
      name: 'Jane Doe',
      address: 'jane@acme.ai',
    })
    expect(parseAddress('"Doe, Jane" <jane@acme.ai>')).toEqual({
      name: 'Doe, Jane',
      address: 'jane@acme.ai',
    })
  })

  it('rejects invalid addresses', () => {
    expect(parseAddress('jane')).toBeNull()
    expect(parseAddress('jane@localhost')).toBeNull()
    expect(parseAddress('Jane <not an address>')).toBeNull()
    expect(parseAddress('jane @acme.ai')).toBeNull()
  })

  it('normalizes to a lowercase bare address', () => {
    expect(bareAddress('Jane <Jane@Acme.AI>')).toBe('jane@acme.ai')
    expect(bareAddress('nope')).toBeNull()
  })
})

describe('splitAddressList', () => {
  it('splits on commas, semicolons and new lines', () => {
    expect(splitAddressList('a@x.io, b@y.io;c@z.io\nd@w.io')).toEqual([
      'a@x.io',
      'b@y.io',
      'c@z.io',
      'd@w.io',
    ])
  })

  it('keeps quoted names and bracketed addresses together', () => {
    expect(splitAddressList('"Doe, Jane" <jane@acme.ai>, Bob <bob@acme.ai>')).toEqual([
      '"Doe, Jane" <jane@acme.ai>',
      'Bob <bob@acme.ai>',
    ])
  })

  it('ignores empty entries', () => {
    expect(splitAddressList(' , ;\n')).toEqual([])
  })
})
