import { describe, expect, it } from 'vitest'
import {
  availableVariables,
  customVariablesIn,
  isBuiltInVariable,
  missingCounts,
  missingVariables,
  recipientsMissingAny,
  type TVariableSource,
} from './campaign-variables'

const RECIPIENTS: TVariableSource[] = [
  { variables: { company: 'Acme', role: 'CTO' } },
  { variables: { company: '  ' } },
  { variables: {} },
]

describe('campaign variables', () => {
  it('knows the built-ins every recipient gets', () => {
    expect(isBuiltInVariable('first_name')).toBe(true)
    expect(isBuiltInVariable('sender_email')).toBe(true)
    expect(isBuiltInVariable('company')).toBe(false)
  })

  it('lists the placeholders recipients must supply', () => {
    expect(
      customVariablesIn('Hi {{first_name}} at {{company}}', '{{role}} {{ company }} {{email}}'),
    ).toEqual(['company', 'role'])
  })

  it('treats absent and blank values as missing, like the server', () => {
    expect(missingVariables({ company: 'Acme', role: ' ' }, ['company', 'role', 'team'])).toEqual([
      'role',
      'team',
    ])
    expect(missingVariables({}, [])).toEqual([])
    expect(
      missingVariables(Object.create(null) as Record<string, string>, ['constructor']),
    ).toEqual(['constructor'])
  })

  it('counts missing values per variable and per recipient', () => {
    expect(missingCounts(RECIPIENTS, ['company', 'role', 'team'])).toEqual({
      company: 2,
      role: 2,
      team: 3,
    })
    expect(missingCounts([RECIPIENTS[0]], ['company'])).toEqual({})
    expect(missingCounts(RECIPIENTS, [])).toEqual({})
    expect(recipientsMissingAny(RECIPIENTS, ['company'])).toBe(2)
    expect(recipientsMissingAny(RECIPIENTS, [])).toBe(0)
  })

  it('offers built-ins, recipient keys and the placeholders already used', () => {
    expect(availableVariables(['email', 'company'], 'Hi {{team}}', '{{first_name}}')).toEqual([
      'email',
      'name',
      'first_name',
      'last_name',
      'sender_name',
      'sender_email',
      'company',
      'team',
    ])
  })
})
