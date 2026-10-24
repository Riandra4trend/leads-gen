const PLACEHOLDER = /\{\{ ?([A-Za-z_][A-Za-z0-9_]{0,63}) ?\}\}/g

export function substituteSequential(
  text: string,
  pairs: readonly (readonly [string, string])[],
): string {
  let result = text
  for (const [key, value] of pairs) {
    result = result.replaceAll(`{{${key}}}`, () => value).replaceAll(`{{ ${key} }}`, () => value)
  }
  return result
}

export function renderSinglePass(text: string, vars: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (match, name: string) =>
    Object.hasOwn(vars, name) ? vars[name] : match,
  )
}

export function placeholdersIn(text: string): string[] {
  const names = new Set<string>()
  for (const match of text.matchAll(PLACEHOLDER)) names.add(match[1])
  return [...names]
}
