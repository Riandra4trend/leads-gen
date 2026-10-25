import { findString, isJsonObject, parseJsonc, valueAt, type JsonPath } from './jsonc.mts'

export const D1_PLACEHOLDER = '00000000-0000-0000-0000-000000000000'
export const KV_PLACEHOLDER = '00000000000000000000000000000000'
export const DEFAULT_SENDER_DOMAINS = ['weaveward.com']

export type ResourceSlot = 'd1' | 'd1Preview' | 'kv' | 'kvPreview'

type SlotSpec = {
  label: string
  idPath: JsonPath
  placeholder: string
  format: RegExp
  bindingPath: JsonPath
  binding: string
}

const D1_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const KV_ID = /^[0-9a-f]{32}$/

export const RESOURCE_SLOTS: Readonly<Record<ResourceSlot, SlotSpec>> = {
  d1: {
    label: 'd1_databases[0].database_id',
    idPath: ['d1_databases', 0, 'database_id'],
    placeholder: D1_PLACEHOLDER,
    format: D1_ID,
    bindingPath: ['d1_databases', 0, 'binding'],
    binding: 'DB',
  },
  d1Preview: {
    label: 'previews.d1_databases[0].database_id',
    idPath: ['previews', 'd1_databases', 0, 'database_id'],
    placeholder: D1_PLACEHOLDER,
    format: D1_ID,
    bindingPath: ['previews', 'd1_databases', 0, 'binding'],
    binding: 'DB',
  },
  kv: {
    label: 'kv_namespaces[0].id',
    idPath: ['kv_namespaces', 0, 'id'],
    placeholder: KV_PLACEHOLDER,
    format: KV_ID,
    bindingPath: ['kv_namespaces', 0, 'binding'],
    binding: 'FILES',
  },
  kvPreview: {
    label: 'previews.kv_namespaces[0].id',
    idPath: ['previews', 'kv_namespaces', 0, 'id'],
    placeholder: KV_PLACEHOLDER,
    format: KV_ID,
    bindingPath: ['previews', 'kv_namespaces', 0, 'binding'],
    binding: 'FILES',
  },
}

export const SLOT_ORDER: readonly ResourceSlot[] = ['d1', 'd1Preview', 'kv', 'kvPreview']

export type WranglerSummary = {
  workerName: string
  databaseName: string
  previewDatabaseName: string
  ids: Record<ResourceSlot, string>
  senderDomains: string[]
  hasAddressesKey: boolean
}

export type IdChange = { slot: ResourceSlot; line: number; before: string; after: string }

function requireString(value: unknown, label: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new Error(`wrangler.jsonc: ${label} is missing`)
  }
  return value
}

// Mirrors readSenderDomains in src/config.ts: unset means weaveward.com, an empty value disables sending.
export function parseSenderDomains(raw: string | undefined): string[] {
  if (raw === undefined) return [...DEFAULT_SENDER_DOMAINS]
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry !== '')
}

export function readWranglerSummary(text: string): WranglerSummary {
  const { value } = parseJsonc(text)
  if (!isJsonObject(value)) throw new Error('wrangler.jsonc must hold an object')
  for (const slot of SLOT_ORDER) {
    const spec = RESOURCE_SLOTS[slot]
    if (valueAt(value, spec.bindingPath) !== spec.binding) {
      throw new Error(`wrangler.jsonc: expected binding ${spec.binding} next to ${spec.label}`)
    }
  }
  const ids = Object.fromEntries(
    SLOT_ORDER.map((slot) => [
      slot,
      requireString(valueAt(value, RESOURCE_SLOTS[slot].idPath), RESOURCE_SLOTS[slot].label),
    ]),
  ) as Record<ResourceSlot, string>
  const senderDomains = valueAt(value, ['vars', 'SENDER_DOMAINS'])
  return {
    workerName: requireString(value.name, 'name'),
    databaseName: requireString(
      valueAt(value, ['d1_databases', 0, 'database_name']),
      'database_name',
    ),
    previewDatabaseName: requireString(
      valueAt(value, ['previews', 'd1_databases', 0, 'database_name']),
      'previews database_name',
    ),
    ids,
    senderDomains: parseSenderDomains(
      typeof senderDomains === 'string' ? senderDomains : undefined,
    ),
    hasAddressesKey: Object.hasOwn(value, 'addresses'),
  }
}

export function isPlaceholder(slot: ResourceSlot, id: string): boolean {
  return id === RESOURCE_SLOTS[slot].placeholder
}

function lineAt(text: string, offset: number): { number: number; start: number; end: number } {
  const start = text.lastIndexOf('\n', offset - 1) + 1
  const newline = text.indexOf('\n', offset)
  return {
    number: text.slice(0, start).split('\n').length,
    start,
    end: newline === -1 ? text.length : newline,
  }
}

// Replaces only the all-zero placeholder ids. A slot that already holds a different real id is never
// overwritten, because that would silently point the Worker at another database or namespace.
export function writeResourceIds(
  text: string,
  ids: Partial<Record<ResourceSlot, string>>,
): { text: string; changes: IdChange[] } {
  const document = parseJsonc(text)
  const edits: { slot: ResourceSlot; start: number; end: number; id: string }[] = []
  for (const slot of SLOT_ORDER) {
    const id = ids[slot]
    if (id === undefined) continue
    const spec = RESOURCE_SLOTS[slot]
    if (!spec.format.test(id)) throw new Error(`${spec.label}: "${id}" is not a valid id`)
    const span = findString(document, spec.idPath)
    if (span === undefined) throw new Error(`wrangler.jsonc: ${spec.label} is missing`)
    if (span.value === id) continue
    if (span.value !== spec.placeholder) {
      throw new Error(`${spec.label} already holds a different id; refusing to overwrite it`)
    }
    edits.push({ slot, start: span.start, end: span.end, id })
  }

  let next = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
    next = `${next.slice(0, edit.start)}${JSON.stringify(edit.id)}${next.slice(edit.end)}`
  }
  const nextLines = next.split('\n')
  const changes = edits.map((edit) => {
    const line = lineAt(text, edit.start)
    return {
      slot: edit.slot,
      line: line.number,
      before: text.slice(line.start, line.end).trim(),
      after: nextLines[line.number - 1].trim(),
    }
  })
  return { text: next, changes }
}
