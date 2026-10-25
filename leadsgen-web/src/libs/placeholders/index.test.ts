import { describe, expect, it } from 'vitest'
import { insertPlaceholder, placeholderProblems, placeholdersIn } from './index'

describe('placeholdersIn', () => {
  it('finds the names the server substitutes, once each and in order', () => {
    expect(
      placeholdersIn('Hi {{first_name}}', 'At {{ company }}, {{first_name}} and {{x_1}}'),
    ).toEqual(['first_name', 'company', 'x_1'])
  })

  it('ignores text the server leaves untouched', () => {
    expect(placeholdersIn('{{  wide  }} {{first name}} {{1st}} {single} {{a-b}}')).toEqual([])
    expect(placeholdersIn(`{{${'a'.repeat(65)}}}`)).toEqual([])
  })

  it('keeps the case the template uses', () => {
    expect(placeholdersIn('{{Company}}')).toEqual(['Company'])
  })
})

describe('placeholderProblems', () => {
  it('flags double braces that are not valid placeholders', () => {
    expect(placeholderProblems('Hi {{first name}} and {{ company }}')).toEqual([
      {
        token: '{{first name}}',
        message:
          '{{first name}} is not a placeholder. Use letters, numbers and underscores, for example {{first_name}}.',
      },
    ])
  })

  it('flags names with capitals because recipient keys are lowercase', () => {
    expect(placeholderProblems('{{Company}}')[0].message).toBe(
      '{{Company}} never gets a value because variable names are lowercase. Use {{company}}.',
    )
  })

  it('flags single braces once, across every text', () => {
    expect(placeholderProblems('Hi {name}', 'Bye {name} {{name}}')).toEqual([
      { token: '{name}', message: '{name} needs double braces: {{name}}.' },
    ])
  })

  it('accepts clean templates', () => {
    expect(
      placeholderProblems('Hi {{first_name}}', 'Thanks, {{ sender_name }}', '{"a": 1}'),
    ).toEqual([])
  })
})

describe('insertPlaceholder', () => {
  it('replaces the selection and moves the cursor after the token', () => {
    expect(insertPlaceholder('Hi there', 3, 8, 'first_name')).toEqual({
      text: 'Hi {{first_name}}',
      cursor: 17,
    })
  })

  it('clamps positions outside the text', () => {
    expect(insertPlaceholder('Hi', 10, 20, 'name')).toEqual({ text: 'Hi{{name}}', cursor: 10 })
    expect(insertPlaceholder('Hi', -5, -1, 'name')).toEqual({ text: '{{name}}Hi', cursor: 8 })
  })
})
