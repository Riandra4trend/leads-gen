export type JsonPath = readonly (string | number)[]
export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
export type StringSpan = { path: JsonPath; start: number; end: number; value: string }
export type JsoncDocument = { value: JsonValue; strings: StringSpan[] }

const LITERAL = /true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y

// A small JSON-with-comments reader that also records where every string value sits, so callers can
// rewrite one value in place and keep the comments and layout of the file untouched.
export function parseJsonc(text: string): JsoncDocument {
  const strings: StringSpan[] = []
  let pos = 0

  function fail(message: string): never {
    throw new SyntaxError(`Invalid JSONC: ${message} at offset ${pos}`)
  }

  function skipTrivia(): void {
    while (pos < text.length) {
      const char = text[pos]
      if (char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '﻿') {
        pos++
      } else if (char === '/' && text[pos + 1] === '/') {
        const end = text.indexOf('\n', pos)
        pos = end === -1 ? text.length : end
      } else if (char === '/' && text[pos + 1] === '*') {
        const end = text.indexOf('*/', pos + 2)
        if (end === -1) fail('unterminated comment')
        pos = end + 2
      } else {
        return
      }
    }
  }

  function readString(): { start: number; end: number; value: string } {
    const start = pos
    pos++
    while (pos < text.length && text[pos] !== '"') {
      if (text[pos] === '\n') fail('line break inside a string')
      pos += text[pos] === '\\' ? 2 : 1
    }
    if (pos >= text.length) fail('unterminated string')
    pos++
    return { start, end: pos, value: JSON.parse(text.slice(start, pos)) as string }
  }

  function expect(char: string): void {
    skipTrivia()
    if (text[pos] !== char) fail(`expected "${char}"`)
    pos++
  }

  function readMembers(close: string, readMember: () => void): void {
    pos++
    for (;;) {
      skipTrivia()
      if (text[pos] === close) {
        pos++
        return
      }
      readMember()
      skipTrivia()
      if (text[pos] === ',') pos++
      else if (text[pos] !== close) fail(`expected "," or "${close}"`)
    }
  }

  function readValue(path: JsonPath): JsonValue {
    skipTrivia()
    const char = text[pos]
    if (char === '{') {
      const object: Record<string, JsonValue> = {}
      readMembers('}', () => {
        if (text[pos] !== '"') fail('expected a property name')
        const key = readString().value
        expect(':')
        object[key] = readValue([...path, key])
      })
      return object
    }
    if (char === '[') {
      const array: JsonValue[] = []
      readMembers(']', () => {
        array.push(readValue([...path, array.length]))
      })
      return array
    }
    if (char === '"') {
      const span = readString()
      strings.push({ path, ...span })
      return span.value
    }
    LITERAL.lastIndex = pos
    const match = LITERAL.exec(text)
    if (match === null) fail('unexpected token')
    pos += match[0].length
    return JSON.parse(match[0]) as JsonValue
  }

  const value = readValue([])
  skipTrivia()
  if (pos !== text.length) fail('unexpected content after the document')
  return { value, strings }
}

export function samePath(a: JsonPath, b: JsonPath): boolean {
  return a.length === b.length && a.every((part, index) => part === b[index])
}

export function findString(document: JsoncDocument, path: JsonPath): StringSpan | undefined {
  return document.strings.find((span) => samePath(span.path, path))
}

export function isJsonObject(value: JsonValue | undefined): value is { [key: string]: JsonValue } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function valueAt(value: JsonValue, path: JsonPath): JsonValue | undefined {
  let current: JsonValue | undefined = value
  for (const part of path) {
    if (Array.isArray(current) && typeof part === 'number') current = current[part]
    else if (isJsonObject(current) && typeof part === 'string') current = current[part]
    else return undefined
  }
  return current
}
