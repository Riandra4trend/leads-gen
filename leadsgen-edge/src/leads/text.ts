// Rust's `char::is_whitespace` (Unicode White_Space). Unlike JavaScript's trim and \s it includes
// U+0085 and excludes U+FEFF; every member is in the BMP, so one UTF-16 unit is one character.
function isRustWhitespace(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    code === 0x20 ||
    code === 0x85 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  )
}

export function rustTrim(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && isRustWhitespace(value.charCodeAt(start))) start += 1
  while (end > start && isRustWhitespace(value.charCodeAt(end - 1))) end -= 1
  return value.slice(start, end)
}

export function splitWhitespace(value: string): string[] {
  const tokens: string[] = []
  let start = -1
  for (let i = 0; i <= value.length; i += 1) {
    const boundary = i === value.length || isRustWhitespace(value.charCodeAt(i))
    if (boundary && start !== -1) {
      tokens.push(value.slice(start, i))
      start = -1
    } else if (!boundary && start === -1) {
      start = i
    }
  }
  return tokens
}

export function isBlank(value: string | null | undefined): boolean {
  return value === null || value === undefined || rustTrim(value) === ''
}

export function nonBlank(value: string | null | undefined): string | null {
  return isBlank(value) ? null : (value as string)
}

export function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (char) => char.toLowerCase())
}

// Orders like Rust `String` comparison (UTF-8 bytes, so code points); plain `<` compares UTF-16 units.
export function compareCodePoints(left: string, right: string): number {
  const length = Math.min(left.length, right.length)
  for (let i = 0; i < length; i += 1) {
    const a = left.charCodeAt(i)
    const b = right.charCodeAt(i)
    if (a === b) continue
    const aSurrogate = a >= 0xd800 && a <= 0xdfff
    const bSurrogate = b >= 0xd800 && b <= 0xdfff
    if (aSurrogate !== bSurrogate) return aSurrogate ? 1 : -1
    return a - b
  }
  return left.length - right.length
}

export function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value
}
