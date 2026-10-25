function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

export function sqlString(value: string): string {
  if (hasControlCharacter(value)) {
    throw new RangeError('A SQL string literal must not contain NUL or control characters')
  }
  return `'${value.replaceAll("'", "''")}'`
}

export function sqlNullableString(value: string | null): string {
  return value === null ? 'NULL' : sqlString(value)
}

export function sqlInteger(value: number): string {
  if (!Number.isSafeInteger(value)) throw new RangeError('A SQL integer must be a safe integer')
  return String(value)
}

// Free text (templates, names, JSON) travels as a UTF-8 blob, so no user text ever appears in the SQL
// itself. That keeps quotes, newlines and phrases such as "BEGIN TRANSACTION" away from Wrangler's
// statement splitter.
export function sqlText(value: string): string {
  if (value.includes('\u0000')) throw new RangeError('SQL text must not contain NUL')
  let hex = ''
  for (const byte of new TextEncoder().encode(value)) hex += byte.toString(16).padStart(2, '0')
  return `CAST(X'${hex}' AS TEXT)`
}

export function sqlNullableText(value: string | null): string {
  return value === null ? 'NULL' : sqlText(value)
}
