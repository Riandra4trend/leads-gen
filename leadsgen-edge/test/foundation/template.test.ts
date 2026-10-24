import { describe, expect, it } from 'vitest'
import { placeholdersIn, renderSinglePass, substituteSequential } from '../../src/lib/template'

describe('template engines', () => {
  it('substitutes sequentially in pair order with both brace forms (Rust semantics)', () => {
    const text = 'Hi {{founder_first_name}}, loved {{company_name}} in {{ industry }}.'
    const result = substituteSequential(text, [
      ['founder_first_name', 'Grace'],
      ['company_name', 'alpha Inc'],
      ['industry', 'Fintech'],
    ])
    expect(result).toBe('Hi Grace, loved alpha Inc in Fintech.')
  })

  it('lets a sequential value expand a later variable, as Rust does', () => {
    const result = substituteSequential('{{a}}', [
      ['a', '{{b}}'],
      ['b', 'expanded'],
    ])
    expect(result).toBe('expanded')
  })

  it('leaves unknown variables and other spacing untouched', () => {
    expect(substituteSequential('{{  a  }} {{x}}', [['a', '1']])).toBe('{{  a  }} {{x}}')
  })

  it('treats dollar patterns in values literally', () => {
    expect(substituteSequential('{{a}}', [['a', "$& $1 $$ $'"]])).toBe("$& $1 $$ $'")
    expect(renderSinglePass('{{a}}', { a: '$&' })).toBe('$&')
  })

  it('renders campaigns in a single pass that never re-expands values', () => {
    const vars = { name: '{{email}}', email: 'jane@acme.ai' }
    expect(renderSinglePass('Hi {{ name }} <{{email}}>', vars)).toBe('Hi {{email}} <jane@acme.ai>')
  })

  it('keeps unknown placeholders as they are in single-pass rendering', () => {
    expect(renderSinglePass('{{missing}} {{ name }}', { name: 'Jane' })).toBe('{{missing}} Jane')
  })

  it('lists placeholder names in first-seen order without duplicates', () => {
    expect(placeholdersIn('{{ b }} {{a}} {{b}} {{ c}}')).toEqual(['b', 'a', 'c'])
  })
})
