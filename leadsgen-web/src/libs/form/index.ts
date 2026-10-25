export type TFieldErrorItem = { message?: string }

export function toFieldErrors(errors: readonly unknown[]): TFieldErrorItem[] {
  return errors.map((error) => {
    if (typeof error === 'string') {
      return { message: error }
    }
    if (typeof error === 'object' && error !== null && 'message' in error) {
      return { message: String(error.message) }
    }
    return { message: undefined }
  })
}

export function fieldErrorsFor<TName extends string>(
  fields: Record<string, string>,
  names: readonly TName[],
): Partial<Record<TName, string>> {
  const result: Partial<Record<TName, string>> = {}
  for (const [path, message] of Object.entries(fields)) {
    const head = path.split('.')[0]
    const name = names.find((candidate) => candidate === head)
    if (name !== undefined && result[name] === undefined) {
      result[name] = message
    }
  }
  return result
}
