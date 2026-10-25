import { placeholdersIn, renderSinglePass } from '../lib/template'

// 6.2.11: always available to campaign templates. Recipients may override the name parts, never the rest.
export const BUILT_IN_VARIABLES = [
  'email',
  'name',
  'first_name',
  'last_name',
  'sender_name',
  'sender_email',
] as const

const BUILT_INS: ReadonlySet<string> = new Set(BUILT_IN_VARIABLES)
const OVERRIDABLE: ReadonlySet<string> = new Set(['name', 'first_name', 'last_name'])

export const RENDERED_SUBJECT_MAX = 998
export const RENDERED_BODY_MAX = 200_000
export const TEST_SUBJECT_PREFIX = '[Test] '

export type CampaignTemplate = {
  fromAddress: string
  fromName: string | null
  subjectTemplate: string
  bodyTemplate: string
  includeOptOut: boolean
  optOutText: string
}

export type RecipientValues = {
  email: string
  name: string | null
  variables: Readonly<Record<string, string>>
}

export type RenderedMessage = { subject: string; body: string; headers: Record<string, string> }

// Stored variables come from JSON, so lookups must ignore inherited names such as `constructor`.
export function ownValue(
  record: Readonly<Record<string, string>>,
  key: string,
): string | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined
}

function nonBlank(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

// Cuts at `max` UTF-16 units without splitting a surrogate pair.
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text
  const cut = text.charCodeAt(max - 1)
  return text.slice(0, cut >= 0xd800 && cut <= 0xdbff ? max - 1 : max)
}

export function templateVariablesOf(
  template: Pick<CampaignTemplate, 'subjectTemplate' | 'bodyTemplate'>,
) {
  return [
    ...new Set([
      ...placeholdersIn(template.subjectTemplate),
      ...placeholdersIn(template.bodyTemplate),
    ]),
  ]
}

// The placeholders a recipient must supply: everything in the templates that is not a built-in.
export function customVariablesOf(
  template: Pick<CampaignTemplate, 'subjectTemplate' | 'bodyTemplate'>,
): string[] {
  return templateVariablesOf(template).filter((name) => !BUILT_INS.has(name))
}

export function missingVariablesFor(
  recipient: Pick<RecipientValues, 'variables'>,
  used: readonly string[],
): string[] {
  return used.filter((name) => nonBlank(ownValue(recipient.variables, name)) === null)
}

export function variablesFor(
  template: Pick<CampaignTemplate, 'fromAddress' | 'fromName'>,
  recipient: RecipientValues,
): Record<string, string> {
  const name = nonBlank(recipient.name) ?? nonBlank(ownValue(recipient.variables, 'name')) ?? ''
  const [first = '', ...rest] = name.split(/\s+/).filter((part) => part !== '')
  const vars: Record<string, string> = Object.create(null)
  vars.email = recipient.email
  vars.name = name
  vars.first_name = first
  vars.last_name = rest.join(' ')
  vars.sender_name = template.fromName ?? ''
  vars.sender_email = template.fromAddress
  for (const [key, value] of Object.entries(recipient.variables)) {
    if (!BUILT_INS.has(key)) vars[key] = value
    else if (OVERRIDABLE.has(key) && nonBlank(value) !== null) vars[key] = value.trim()
  }
  return vars
}

export function listUnsubscribeHeaders(fromAddress: string): Record<string, string> {
  return { 'List-Unsubscribe': `<mailto:${fromAddress}?subject=unsubscribe>` }
}

// 7.8: one regex pass that never re-expands a value, so CSV data cannot inject other variables. The
// opt-out footer survives even when a huge expansion has to be cut to fit the column.
export function renderForRecipient(
  template: CampaignTemplate,
  recipient: RecipientValues,
): RenderedMessage {
  const vars = variablesFor(template, recipient)
  const subject = renderSinglePass(template.subjectTemplate, vars)
    .replace(/[\r\n]+/g, ' ')
    .trim()
  const footer = template.includeOptOut ? `\n\n--\n${template.optOutText}` : ''
  const body = clipText(
    renderSinglePass(template.bodyTemplate, vars),
    RENDERED_BODY_MAX - footer.length,
  )
  return {
    subject: clipText(subject, RENDERED_SUBJECT_MAX),
    body: body + footer,
    headers: listUnsubscribeHeaders(template.fromAddress),
  }
}

export function testSubject(subject: string): string {
  return clipText(`${TEST_SUBJECT_PREFIX}${subject}`, RENDERED_SUBJECT_MAX)
}
