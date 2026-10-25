const BOM = '﻿'
const HEADER_KEY = /^[a-z][a-z0-9_]{0,63}$/

export const CSV_DELIMITERS = [',', ';', '\t'] as const

export type TCsvDelimiter = (typeof CSV_DELIMITERS)[number]

export type TCsvTable = {
  headers: string[]
  rows: string[][]
}

function stripBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(BOM.length) : text
}

function firstRecordText(text: string): string {
  let quoted = false
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '"') {
      quoted = !quoted
    } else if (!quoted && (char === '\n' || char === '\r')) {
      return text.slice(0, index)
    }
  }
  return text
}

function countOutsideQuotes(text: string, delimiter: string): number {
  let quoted = false
  let count = 0
  for (const char of text) {
    if (char === '"') {
      quoted = !quoted
    } else if (!quoted && char === delimiter) {
      count += 1
    }
  }
  return count
}

export function detectDelimiter(text: string): TCsvDelimiter {
  const header = firstRecordText(stripBom(text))
  let best: TCsvDelimiter = ','
  let bestCount = 0
  for (const delimiter of CSV_DELIMITERS) {
    const count = countOutsideQuotes(header, delimiter)
    if (count > bestCount) {
      best = delimiter
      bestCount = count
    }
  }
  return best
}

function isBlankRecord(record: string[]): boolean {
  return record.length === 1 && record[0] === ''
}

export function parseCsv(
  text: string,
  delimiter: TCsvDelimiter = detectDelimiter(text),
): string[][] {
  const input = stripBom(text)
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  let fieldStarted = false

  const endField = () => {
    record.push(field)
    field = ''
    fieldStarted = false
  }
  const endRecord = () => {
    endField()
    if (!isBlankRecord(record)) {
      records.push(record)
    }
    record = []
  }

  let index = 0
  while (index < input.length) {
    const char = input[index]
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') {
        field += '"'
        index += 2
        continue
      }
      if (char === '"') {
        quoted = false
      } else {
        field += char
      }
      index += 1
      continue
    }
    if (char === '"' && !fieldStarted) {
      quoted = true
      fieldStarted = true
    } else if (char === delimiter) {
      endField()
    } else if (char === '\r' || char === '\n') {
      endRecord()
      if (char === '\r' && input[index + 1] === '\n') {
        index += 1
      }
    } else {
      field += char
      fieldStarted = true
    }
    index += 1
  }
  if (fieldStarted || record.length > 0) {
    endRecord()
  }
  return records
}

export function readCsvTable(text: string): TCsvTable {
  const [headers = [], ...rows] = parseCsv(text)
  return { headers: headers.map((header) => header.trim()), rows }
}

export function normalizeHeader(header: string): string | null {
  const key = header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+/, '')
    .replace(/_+$/, '')
  return HEADER_KEY.test(key) ? key : null
}
