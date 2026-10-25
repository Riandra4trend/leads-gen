import { placeholdersIn } from '@/libs/placeholders'

export const BUILT_IN_VARIABLES = [
  'email',
  'name',
  'first_name',
  'last_name',
  'sender_name',
  'sender_email',
] as const

export const SENDER_VARIABLES: readonly string[] = ['sender_name', 'sender_email']

const BUILT_INS: ReadonlySet<string> = new Set(BUILT_IN_VARIABLES)

export type TVariableSource = { variables: Readonly<Record<string, string>> }

export function isBuiltInVariable(name: string): boolean {
  return BUILT_INS.has(name)
}

export function customVariablesIn(subject: string, body: string): string[] {
  return placeholdersIn(subject, body).filter((name) => !BUILT_INS.has(name))
}

function hasValue(variables: Readonly<Record<string, string>>, name: string): boolean {
  return Object.hasOwn(variables, name) && variables[name].trim() !== ''
}

export function missingVariables(
  variables: Readonly<Record<string, string>>,
  used: readonly string[],
): string[] {
  return used.filter((name) => !hasValue(variables, name))
}

export function missingCounts(
  recipients: readonly TVariableSource[],
  used: readonly string[],
): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const name of used) {
    const missing = recipients.filter((recipient) => !hasValue(recipient.variables, name)).length
    if (missing > 0) {
      counts[name] = missing
    }
  }
  return counts
}

export function recipientsMissingAny(
  recipients: readonly TVariableSource[],
  used: readonly string[],
): number {
  return recipients.filter((recipient) => missingVariables(recipient.variables, used).length > 0)
    .length
}

export function availableVariables(
  campaignVariables: readonly string[],
  subject: string,
  body: string,
): string[] {
  return [
    ...new Set([...BUILT_IN_VARIABLES, ...campaignVariables, ...placeholdersIn(subject, body)]),
  ]
}
