const PLACEHOLDER = /\{\{ ?([A-Za-z_][A-Za-z0-9_]{0,63}) ?\}\}/g
const DOUBLE_BRACED = /\{\{([^{}]*)\}\}/g
const SINGLE_BRACED = /(?<!\{)\{([A-Za-z_][A-Za-z0-9_]{0,63})\}(?!\})/g
const VALID_INNER = /^ ?[A-Za-z_][A-Za-z0-9_]{0,63} ?$/

export type TPlaceholderProblem = { token: string; message: string }

export function placeholdersIn(...texts: string[]): string[] {
  const names = new Set<string>()
  for (const text of texts) {
    for (const match of text.matchAll(PLACEHOLDER)) {
      names.add(match[1])
    }
  }
  return [...names]
}

export function placeholderToken(name: string): string {
  return `{{${name}}}`
}

function problemsIn(text: string): TPlaceholderProblem[] {
  const problems: TPlaceholderProblem[] = []
  for (const match of text.matchAll(DOUBLE_BRACED)) {
    const token = match[0]
    const inner = match[1]
    if (!VALID_INNER.test(inner)) {
      problems.push({
        token,
        message: `${token} is not a placeholder. Use letters, numbers and underscores, for example {{first_name}}.`,
      })
      continue
    }
    const name = inner.trim()
    if (name !== name.toLowerCase()) {
      problems.push({
        token,
        message: `${token} never gets a value because variable names are lowercase. Use ${placeholderToken(name.toLowerCase())}.`,
      })
    }
  }
  for (const match of text.matchAll(SINGLE_BRACED)) {
    const token = match[0]
    problems.push({
      token,
      message: `${token} needs double braces: ${placeholderToken(match[1])}.`,
    })
  }
  return problems
}

export function placeholderProblems(...texts: string[]): TPlaceholderProblem[] {
  const seen = new Set<string>()
  const problems: TPlaceholderProblem[] = []
  for (const text of texts) {
    for (const problem of problemsIn(text)) {
      if (!seen.has(problem.token)) {
        seen.add(problem.token)
        problems.push(problem)
      }
    }
  }
  return problems
}

export function insertPlaceholder(
  text: string,
  start: number,
  end: number,
  name: string,
): { text: string; cursor: number } {
  const from = Math.max(0, Math.min(start, text.length))
  const to = Math.max(from, Math.min(end, text.length))
  const token = placeholderToken(name)
  return { text: text.slice(0, from) + token + text.slice(to), cursor: from + token.length }
}
