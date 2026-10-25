import type {
  TRecipientInput,
  TRecipientUploadMode,
  TRecipientUploadResult,
} from '@/apis/campaigns/types'
import { detectDelimiter, normalizeHeader, parseCsv } from '@/libs/csv'
import { parseAddress } from '@/libs/email-address'
import { SENDER_VARIABLES } from './campaign-variables'

export const MAX_CAMPAIGN_RECIPIENTS = 500
export const MAX_RECIPIENT_VARIABLES = 30
export const MAX_VARIABLE_VALUE_LENGTH = 1000
export const MAX_VARIABLES_JSON_LENGTH = 8192
export const UPLOAD_CHUNK_SIZE = 500
export const UPLOAD_CHUNK_BYTES = 900_000

const MAX_EMAIL_LENGTH = 254
const MAX_NAME_LENGTH = 200
const MAX_ISSUE_VALUE_LENGTH = 120
const EMAIL_COLUMNS: ReadonlySet<string> = new Set(['email', 'email_address', 'e_mail'])
const NAME_COLUMN = 'name'
const LINE_SEPARATORS: ReadonlySet<string> = new Set([',', ';'])
const KEY_VALUE = /^([^=@<>"]+)=(.*)$/s

export type TImportFormat = 'lines' | 'table'

export type TImportedRecipient = {
  row: number
  email: string
  name: string | null
  variables: Record<string, string>
}

export type TImportIssue = { row: number; value: string; reason: string }

export type TRecipientImport = {
  format: TImportFormat
  recipients: TImportedRecipient[]
  invalid: TImportIssue[]
  duplicates: number
  variables: string[]
  warnings: string[]
  error: string | null
}

export type TChunkUploader = (
  mode: TRecipientUploadMode,
  recipients: TRecipientInput[],
) => Promise<TRecipientUploadResult>

export type TChunkedUpload = {
  result: TRecipientUploadResult
  uploaded: number
  failed: number
  error: unknown
}

type TCandidate = TImportedRecipient & { problem: string | null; value: string }

type TColumn = { index: number; key: string }

const encoder = new TextEncoder()

function emptyImport(format: TImportFormat, error: string | null = null): TRecipientImport {
  return { format, recipients: [], invalid: [], duplicates: 0, variables: [], warnings: [], error }
}

function issueValue(text: string): string {
  const value = text.trim()
  return value.length > MAX_ISSUE_VALUE_LENGTH
    ? `${value.slice(0, MAX_ISSUE_VALUE_LENGTH)}…`
    : value
}

function cleanName(raw: string | null | undefined): string | null {
  let printable = ''
  for (const char of raw ?? '') {
    const code = char.charCodeAt(0)
    printable += code < 0x20 || code === 0x7f ? ' ' : char
  }
  const name = printable.replace(/\s+/g, ' ').trim()
  return name === '' ? null : name
}

function unquote(value: string): string {
  const trimmed = value.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replaceAll('""', '"')
  }
  return trimmed
}

function nameProblem(name: string | null): string | null {
  return name !== null && name.length > MAX_NAME_LENGTH
    ? `the name is longer than ${MAX_NAME_LENGTH} characters`
    : null
}

function valueProblem(key: string, value: string): string | null {
  return value.length > MAX_VARIABLE_VALUE_LENGTH
    ? `the value of ${key} is longer than ${MAX_VARIABLE_VALUE_LENGTH} characters`
    : null
}

function reservedKeyProblem(key: string): string | null {
  if (EMAIL_COLUMNS.has(key)) {
    return 'the email address cannot also be a variable'
  }
  if (SENDER_VARIABLES.includes(key)) {
    return `${key} comes from the campaign sender and cannot be set per recipient`
  }
  return null
}

function newCandidate(row: number, rawEmail: string, value: string): TCandidate {
  const parsed = parseAddress(rawEmail)
  if (!parsed) {
    return {
      row,
      email: '',
      name: null,
      variables: {},
      problem: 'not a valid email address',
      value,
    }
  }
  const email = parsed.address.trim().toLowerCase()
  const name = cleanName(parsed.name)
  const problem =
    email.length > MAX_EMAIL_LENGTH
      ? `the address is longer than ${MAX_EMAIL_LENGTH} characters`
      : nameProblem(name)
  return { row, email, name, variables: {}, problem, value }
}

function setName(candidate: TCandidate, raw: string | null | undefined): void {
  const name = cleanName(raw)
  if (name !== null) {
    candidate.name = name
    candidate.problem ??= nameProblem(name)
  }
}

function setVariable(candidate: TCandidate, key: string, value: string): void {
  candidate.problem ??= reservedKeyProblem(key) ?? valueProblem(key, value)
  if (value !== '') {
    candidate.variables[key] = value
  }
  if (Object.keys(candidate.variables).length > MAX_RECIPIENT_VARIABLES) {
    candidate.problem ??= `at most ${MAX_RECIPIENT_VARIABLES} variables per recipient`
  }
}

function checkVariablesSize(candidate: TCandidate): void {
  if (JSON.stringify(candidate.variables).length > MAX_VARIABLES_JSON_LENGTH) {
    candidate.problem ??= 'the variables take more than 8 KiB'
  }
}

function applyPair(candidate: TCandidate, rawKey: string, rawValue: string): void {
  const key = normalizeHeader(rawKey)
  const value = unquote(rawValue)
  if (key === null) {
    candidate.problem ??= `"${rawKey.trim()}" is not a usable variable name`
  } else if (key === NAME_COLUMN) {
    setName(candidate, value)
  } else {
    setVariable(candidate, key, value)
  }
}

function splitSegments(line: string): string[] {
  const segments: string[] = []
  let current = ''
  let quoted = false
  let bracketed = false
  for (const char of line) {
    if (char === '"') {
      quoted = !quoted
    } else if (!quoted && char === '<') {
      bracketed = true
    } else if (!quoted && char === '>') {
      bracketed = false
    }
    if (!quoted && !bracketed && LINE_SEPARATORS.has(char)) {
      segments.push(current.trim())
      current = ''
      continue
    }
    current += char
  }
  segments.push(current.trim())
  return segments.filter((segment) => segment !== '')
}

function lineCandidates(line: string, row: number) {
  const candidates: TCandidate[] = []
  const issues: TImportIssue[] = []
  for (const segment of splitSegments(line)) {
    const pair = KEY_VALUE.exec(segment)
    const current = candidates[candidates.length - 1]
    if (pair && current) {
      applyPair(current, pair[1], pair[2])
    } else if (pair) {
      issues.push({
        row,
        value: issueValue(segment),
        reason: 'put the email address before key=value pairs',
      })
    } else if (segment.includes('@')) {
      candidates.push(newCandidate(row, segment, segment))
    } else {
      issues.push({
        row,
        value: issueValue(segment),
        reason: 'not an email address or key=value',
      })
    }
  }
  candidates.forEach(checkVariablesSize)
  return { candidates, issues }
}

function finish(
  format: TImportFormat,
  candidates: readonly TCandidate[],
  issues: readonly TImportIssue[],
  variables: string[],
  warnings: string[],
): TRecipientImport {
  const seen = new Set<string>()
  const recipients: TImportedRecipient[] = []
  const invalid = [...issues]
  let duplicates = 0
  for (const { problem, value, ...recipient } of candidates) {
    if (problem !== null) {
      invalid.push({ row: recipient.row, value: issueValue(value), reason: problem })
    } else if (seen.has(recipient.email)) {
      duplicates += 1
    } else {
      seen.add(recipient.email)
      recipients.push(recipient)
    }
  }
  invalid.sort((a, b) => a.row - b.row)
  return { format, recipients, invalid, duplicates, variables, warnings, error: null }
}

function variablesOf(candidates: readonly TCandidate[]): string[] {
  const keys = new Set<string>()
  for (const candidate of candidates) {
    if (candidate.problem === null) {
      Object.keys(candidate.variables).forEach((key) => keys.add(key))
    }
  }
  return [...keys]
}

export function importLines(text: string): TRecipientImport {
  const candidates: TCandidate[] = []
  const issues: TImportIssue[] = []
  text.split(/\r\n|\r|\n/).forEach((line, index) => {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      return
    }
    const parsed = lineCandidates(trimmed, index + 1)
    candidates.push(...parsed.candidates)
    issues.push(...parsed.issues)
  })
  return finish('lines', candidates, issues, variablesOf(candidates), [])
}

function tableColumns(headers: readonly string[], rows: readonly string[][]) {
  const keys = headers.map(normalizeHeader)
  const emailIndex = keys.findIndex((key) => key !== null && EMAIL_COLUMNS.has(key))
  const nameIndex = keys.findIndex((key, index) => key === NAME_COLUMN && index !== emailIndex)
  const columns: TColumn[] = []
  const warnings: string[] = []
  const seen = new Set<string>()
  headers.forEach((label, index) => {
    if (index === emailIndex || index === nameIndex) {
      return
    }
    if (label === '' && rows.every((cells) => (cells[index] ?? '').trim() === '')) {
      return
    }
    const key = keys[index]
    const reserved = key === null ? null : reservedKeyProblem(key)
    if (key === null) {
      warnings.push(
        `Column ${index + 1} ("${label}") is ignored. Name columns with letters, numbers and underscores.`,
      )
    } else if (reserved !== null) {
      warnings.push(`Column "${label}" is ignored because ${reserved}.`)
    } else if (key === NAME_COLUMN || seen.has(key)) {
      warnings.push(`Column "${label}" is ignored because another column is also named ${key}.`)
    } else {
      seen.add(key)
      columns.push({ index, key })
    }
  })
  return { emailIndex, nameIndex, columns, warnings }
}

function rowCandidate(
  cells: readonly string[],
  row: number,
  layout: { emailIndex: number; nameIndex: number; columns: readonly TColumn[]; width: number },
): TCandidate {
  const emailCell = (cells[layout.emailIndex] ?? '').trim()
  const candidate = newCandidate(row, emailCell, emailCell === '' ? cells.join(', ') : emailCell)
  if (emailCell === '') {
    candidate.problem = 'the email cell is empty'
  }
  if (layout.nameIndex !== -1) {
    setName(candidate, cells[layout.nameIndex])
  }
  for (const { index, key } of layout.columns) {
    setVariable(candidate, key, (cells[index] ?? '').trim())
  }
  if (cells.slice(layout.width).some((cell) => cell.trim() !== '')) {
    candidate.problem ??= `the row has ${cells.length} values but the header has ${layout.width} columns`
  }
  checkVariablesSize(candidate)
  return candidate
}

function importTable(records: readonly string[][]): TRecipientImport {
  const [rawHeaders = [], ...rows] = records
  const headers = rawHeaders.map((header) => header.trim())
  const { emailIndex, nameIndex, columns, warnings } = tableColumns(headers, rows)
  if (emailIndex === -1) {
    return emptyImport('table', 'The first row must name the columns and include an email column.')
  }
  if (columns.length > MAX_RECIPIENT_VARIABLES) {
    return emptyImport(
      'table',
      `Use at most ${MAX_RECIPIENT_VARIABLES} variable columns. This file has ${columns.length}.`,
    )
  }
  const layout = { emailIndex, nameIndex, columns, width: headers.length }
  const candidates = rows.flatMap((cells, index) =>
    cells.some((cell) => cell.trim() !== '') ? [rowCandidate(cells, index + 2, layout)] : [],
  )
  return finish(
    'table',
    candidates,
    [],
    columns.map((column) => column.key),
    warnings,
  )
}

function hasEmailHeader(records: readonly string[][]): boolean {
  return (records[0] ?? []).some((cell) => {
    const key = normalizeHeader(cell)
    return key !== null && EMAIL_COLUMNS.has(key)
  })
}

export function importCsv(text: string): TRecipientImport {
  if (text.trim() === '') {
    return emptyImport('table')
  }
  return importTable(parseCsv(text, detectDelimiter(text)))
}

export function importPasted(text: string): TRecipientImport {
  if (text.trim() === '') {
    return emptyImport('lines')
  }
  const records = parseCsv(text, detectDelimiter(text))
  return hasEmailHeader(records) ? importTable(records) : importLines(text)
}

export function toUploadInputs(recipients: readonly TImportedRecipient[]): TRecipientInput[] {
  return recipients.map(({ email, name, variables }) => ({
    email,
    ...(name ? { name } : {}),
    ...(Object.keys(variables).length > 0 ? { variables } : {}),
  }))
}

export function chunkRecipients(
  inputs: readonly TRecipientInput[],
  maxCount: number = UPLOAD_CHUNK_SIZE,
  maxBytes: number = UPLOAD_CHUNK_BYTES,
): TRecipientInput[][] {
  const chunks: TRecipientInput[][] = []
  let current: TRecipientInput[] = []
  let bytes = 0
  for (const input of inputs) {
    const size = encoder.encode(JSON.stringify(input)).length + 1
    if (current.length > 0 && (current.length >= maxCount || bytes + size > maxBytes)) {
      chunks.push(current)
      current = []
      bytes = 0
    }
    current.push(input)
    bytes += size
  }
  if (current.length > 0) {
    chunks.push(current)
  }
  return chunks
}

export function recipientRoom(mode: TRecipientUploadMode, total: number): number {
  return mode === 'replace' ? MAX_CAMPAIGN_RECIPIENTS : Math.max(0, MAX_CAMPAIGN_RECIPIENTS - total)
}

export async function uploadInChunks(
  chunks: readonly TRecipientInput[][],
  mode: TRecipientUploadMode,
  upload: TChunkUploader,
): Promise<TChunkedUpload> {
  const result: TRecipientUploadResult = {
    inserted: 0,
    duplicates: 0,
    suppressed: 0,
    invalid: [],
    total: 0,
  }
  const count = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  let uploaded = 0
  for (const [index, chunk] of chunks.entries()) {
    try {
      const part = await upload(index === 0 ? mode : 'append', chunk)
      result.inserted += part.inserted
      result.duplicates += part.duplicates
      result.suppressed += part.suppressed
      result.invalid.push(
        ...part.invalid.map((item) => ({ ...item, index: item.index + uploaded })),
      )
      result.total = part.total
      uploaded += chunk.length
    } catch (error) {
      return { result, uploaded, failed: count - uploaded, error }
    }
  }
  return { result, uploaded, failed: 0, error: null }
}
