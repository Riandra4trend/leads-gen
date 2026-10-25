// Readers for the JSON columns of messages and inbound_messages. The CHECKs guarantee valid JSON of the
// right type; these still tolerate anything so one odd row can never break a list or a send.

function parse(json: string | null | undefined): unknown {
  if (json === null || json === undefined || json === '') return null
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

export function parseStringList(json: string | null | undefined): string[] {
  const value = parse(json)
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

export function parseStringRecord(json: string | null | undefined): Record<string, string> {
  const value = parse(json)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const record: Record<string, string> = {}
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') record[key] = item
  }
  return record
}

export function parseOutreachContext(
  json: string | null | undefined,
): { company_name: string; website: string | null } | null {
  const value = parse(json)
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
  const { company_name: companyName, website } = value as Record<string, unknown>
  if (typeof companyName !== 'string') return null
  return { company_name: companyName, website: typeof website === 'string' ? website : null }
}
