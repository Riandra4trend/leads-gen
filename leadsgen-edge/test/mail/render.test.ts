import { describe, expect, it } from 'vitest'
import {
  clipText,
  customVariablesOf,
  missingVariablesFor,
  RENDERED_BODY_MAX,
  renderForRecipient,
  testSubject,
  variablesFor,
  type CampaignTemplate,
} from '../../src/mail/render'

const TEMPLATE: CampaignTemplate = {
  fromAddress: 'sales@weaveward.com',
  fromName: 'Weaveward Sales',
  subjectTemplate: 'Hello {{first_name}} at {{ company }}',
  bodyTemplate: 'Hi {{name}},\n{{company}} uses {{tool}}.\n-- {{sender_name}} <{{sender_email}}>',
  includeOptOut: true,
  optOutText: 'Reply "unsubscribe" to opt out.',
}

describe('campaign rendering (7.8)', () => {
  it('renders built-ins and recipient variables in one pass, with the footer and List-Unsubscribe', () => {
    const rendered = renderForRecipient(TEMPLATE, {
      email: 'jane@acme.ai',
      name: 'Jane Q Doe',
      variables: { company: 'Acme', tool: 'Ledgerly' },
    })
    expect(rendered).toEqual({
      subject: 'Hello Jane at Acme',
      body: 'Hi Jane Q Doe,\nAcme uses Ledgerly.\n-- Weaveward Sales <sales@weaveward.com>\n\n--\nReply "unsubscribe" to opt out.',
      headers: { 'List-Unsubscribe': '<mailto:sales@weaveward.com?subject=unsubscribe>' },
    })
  })

  it('never re-expands a value, so CSV data cannot inject other variables', () => {
    const rendered = renderForRecipient(
      { ...TEMPLATE, subjectTemplate: '{{company}}', bodyTemplate: '{{company}} {{tool}}' },
      {
        email: 'x@acme.ai',
        name: null,
        variables: { company: '{{tool}} {{email}}', tool: '{{company}}' },
      },
    )
    expect(rendered.subject).toBe('{{tool}} {{email}}')
    expect(rendered.body.startsWith('{{tool}} {{email}} {{company}}')).toBe(true)
  })

  it('leaves unknown placeholders as they are and never lets a recipient override email', () => {
    const vars = variablesFor(TEMPLATE, {
      email: 'jane@acme.ai',
      name: null,
      variables: { email: 'spoof@evil.io', sender_email: 'spoof@evil.io', first_name: 'J' },
    })
    expect(vars.email).toBe('jane@acme.ai')
    expect(vars.sender_email).toBe('sales@weaveward.com')
    expect(vars.first_name).toBe('J')
    const rendered = renderForRecipient(
      { ...TEMPLATE, bodyTemplate: '{{email}} {{unknown}}', includeOptOut: false },
      { email: 'jane@acme.ai', name: null, variables: { email: 'spoof@evil.io' } },
    )
    expect(rendered.body).toBe('jane@acme.ai {{unknown}}')
  })

  it('derives the name parts from the recipient name, else a name variable', () => {
    expect(
      variablesFor(TEMPLATE, { email: 'a@b.io', name: '  Ada  Lovelace ', variables: {} }),
    ).toMatchObject({ name: 'Ada  Lovelace', first_name: 'Ada', last_name: 'Lovelace' })
    expect(
      variablesFor(TEMPLATE, { email: 'a@b.io', name: null, variables: { name: 'Grace Hopper' } }),
    ).toMatchObject({ name: 'Grace Hopper', first_name: 'Grace', last_name: 'Hopper' })
    expect(variablesFor(TEMPLATE, { email: 'a@b.io', name: null, variables: {} })).toMatchObject({
      name: '',
      first_name: '',
      last_name: '',
    })
  })

  it('replaces line breaks in the subject and omits the footer when opted out', () => {
    const rendered = renderForRecipient(
      { ...TEMPLATE, subjectTemplate: 'Hi {{company}}', includeOptOut: false },
      { email: 'a@b.io', name: null, variables: { company: 'Acme\r\nBcc: evil@x.io' } },
    )
    expect(rendered.subject).toBe('Hi Acme Bcc: evil@x.io')
    expect(rendered.body).not.toContain('unsubscribe')
  })

  it('keeps the opt-out footer even when a huge expansion is cut to fit the column', () => {
    const rendered = renderForRecipient(
      { ...TEMPLATE, bodyTemplate: '{{x}}'.repeat(500) },
      { email: 'a@b.io', name: null, variables: { x: 'y'.repeat(1000) } },
    )
    expect(rendered.body.length).toBe(RENDERED_BODY_MAX)
    expect(rendered.body.endsWith('\n\n--\nReply "unsubscribe" to opt out.')).toBe(true)
  })

  it('lists the custom variables and which ones a recipient misses', () => {
    const used = customVariablesOf(TEMPLATE)
    expect(used).toEqual(['company', 'tool'])
    expect(missingVariablesFor({ variables: { company: 'Acme', tool: '  ' } }, used)).toEqual([
      'tool',
    ])
    expect(
      missingVariablesFor({ variables: JSON.parse('{"constructor":"x"}') }, ['toString']),
    ).toEqual(['toString'])
  })

  it('prefixes test subjects and cuts without splitting a surrogate pair', () => {
    expect(testSubject('Hello')).toBe('[Test] Hello')
    expect(testSubject('x'.repeat(998))).toHaveLength(998)
    expect(clipText('ab\u{1F600}', 3)).toBe('ab')
  })
})
