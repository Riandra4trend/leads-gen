import { parse, TomlError } from 'smol-toml'
import {
  profileInputSchema,
  type THighlightInput,
  type TProfileInput,
} from '../../src/contracts/profile.ts'
import { formatFrom, isAllowedSender } from '../../src/lib/email-address.ts'

export const DAILY_LIMIT_MAX = 100
export const HIGHLIGHTS_JSON_MAX = 65_536

// Rust defaults from leadsgen-infra config.rs and leadsgen-core entities.rs.
const DEFAULT_MAX_HIGHLIGHTS = 3
const DEFAULT_MIN_DELAY_SECS = 2
const DEFAULT_MAX_DELAY_SECS = 5
const DEFAULT_DAILY_LIMIT = 20

export type ProfileImport = {
  profile: TProfileInput
  resumePath: string | null
  warnings: string[]
}

export type ProfileMappingResult =
  { ok: true; value: ProfileImport } | { ok: false; errors: string[] }

type Table = Record<string, unknown>

function isTable(value: unknown): value is Table {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Every message names a field path and never the value, so leadsgen.toml contents cannot reach a log.
class FieldReader {
  readonly errors: string[] = []

  table(parent: Table, key: string, path: string, required: boolean): Table {
    const value = parent[key]
    if (value === undefined && !required) return {}
    if (isTable(value)) return value
    this.errors.push(`${path}: ${value === undefined ? 'missing table' : 'expected a table'}`)
    return {}
  }

  // Without a fallback the field is required.
  string(parent: Table, key: string, path: string, fallback?: string | null): string | null {
    const value = parent[key]
    if (typeof value === 'string') return value
    if (value === undefined && fallback !== undefined) return fallback
    this.errors.push(`${path}: ${value === undefined ? 'missing' : 'expected a string'}`)
    return null
  }

  integer(parent: Table, key: string, path: string, fallback: number): number {
    const value = parent[key]
    if (value === undefined) return fallback
    if (typeof value === 'number' && Number.isSafeInteger(value)) return value
    this.errors.push(`${path}: expected an integer`)
    return fallback
  }

  boolean(parent: Table, key: string, path: string, fallback: boolean): boolean {
    const value = parent[key]
    if (value === undefined) return fallback
    if (typeof value === 'boolean') return value
    this.errors.push(`${path}: expected true or false`)
    return fallback
  }

  stringList(parent: Table, key: string, path: string): string[] {
    const value = parent[key]
    if (value === undefined) return []
    if (Array.isArray(value) && value.every((item) => typeof item === 'string')) return value
    this.errors.push(`${path}: expected a list of strings`)
    return []
  }

  highlights(parent: Table, key: string, path: string): THighlightInput[] {
    const value = parent[key]
    if (value === undefined) return []
    if (!Array.isArray(value)) {
      this.errors.push(`${path}: expected [[${path}]] tables`)
      return []
    }
    return value.flatMap((item, index) => {
      const itemPath = `${path}[${index}]`
      if (!isTable(item)) {
        this.errors.push(`${itemPath}: expected a table`)
        return []
      }
      return [
        {
          text: this.string(item, 'text', `${itemPath}.text`) ?? '',
          keywords: this.stringList(item, 'keywords', `${itemPath}.keywords`),
          pinned: this.boolean(item, 'pinned', `${itemPath}.pinned`, false),
        },
      ]
    })
  }
}

function blankToNull(value: string | null): string | null {
  const trimmed = value?.trim() ?? ''
  return trimmed === '' ? null : trimmed
}

// Reads only [email].from and from_name, [applicant], [template] and [outreach]. [email].api_token,
// provider and cloudflare_account_id are never touched, and [storage] is not used on the edge.
export function profileFromDocument(document: Table): ProfileMappingResult {
  const read = new FieldReader()
  const warnings: string[] = []

  const email = read.table(document, 'email', 'email', true)
  const applicant = read.table(document, 'applicant', 'applicant', true)
  const template = read.table(document, 'template', 'template', true)
  const outreach = read.table(document, 'outreach', 'outreach', false)
  if (read.errors.length > 0) return { ok: false, errors: read.errors }

  const from = read.string(email, 'from', 'email.from') ?? ''
  const address = from.trim().toLowerCase()
  if (address !== from) warnings.push('email.from was trimmed and lowercased')

  let dailyLimit = read.integer(
    outreach,
    'daily_limit',
    'outreach.daily_limit',
    DEFAULT_DAILY_LIMIT,
  )
  if (dailyLimit < 0 || dailyLimit > DAILY_LIMIT_MAX) {
    dailyLimit = Math.min(DAILY_LIMIT_MAX, Math.max(0, dailyLimit))
    warnings.push(
      `outreach.daily_limit was clamped to ${dailyLimit} (allowed 0..${DAILY_LIMIT_MAX})`,
    )
  }

  const candidate: TProfileInput = {
    applicant: {
      name: (read.string(applicant, 'name', 'applicant.name') ?? '').trim(),
      email: (read.string(applicant, 'email', 'applicant.email') ?? '').trim(),
      portfolio: blankToNull(read.string(applicant, 'portfolio', 'applicant.portfolio', null)),
      max_highlights: read.integer(
        applicant,
        'max_highlights',
        'applicant.max_highlights',
        DEFAULT_MAX_HIGHLIGHTS,
      ),
      highlights: read.highlights(applicant, 'highlights', 'applicant.highlights'),
    },
    template: {
      subject: read.string(template, 'subject', 'template.subject') ?? '',
      body: read.string(template, 'body', 'template.body') ?? '',
    },
    outreach: {
      daily_limit: dailyLimit,
      min_delay_secs: read.integer(
        outreach,
        'min_delay_secs',
        'outreach.min_delay_secs',
        DEFAULT_MIN_DELAY_SECS,
      ),
      max_delay_secs: read.integer(
        outreach,
        'max_delay_secs',
        'outreach.max_delay_secs',
        DEFAULT_MAX_DELAY_SECS,
      ),
    },
    sender: {
      address,
      name: blankToNull(read.string(email, 'from_name', 'email.from_name', null)),
    },
  }
  const resumePath = blankToNull(
    read.string(applicant, 'resume_path', 'applicant.resume_path', null),
  )

  if (read.errors.length > 0) return { ok: false, errors: read.errors }
  const parsed = profileInputSchema.safeParse(candidate)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`),
    }
  }
  if (JSON.stringify(parsed.data.applicant.highlights).length > HIGHLIGHTS_JSON_MAX) {
    return { ok: false, errors: ['applicant.highlights: too large to store (64 KiB of JSON)'] }
  }
  return { ok: true, value: { profile: parsed.data, resumePath, warnings } }
}

export function profileFromToml(raw: string): ProfileMappingResult {
  let document: Table
  try {
    document = parse(raw, { unsafeKeyBehaviour: 'drop' })
  } catch (error) {
    const where = error instanceof TomlError ? ` (line ${error.line}, column ${error.column})` : ''
    return { ok: false, errors: [`leadsgen.toml is not valid TOML${where}`] }
  }
  return profileFromDocument(document)
}

export function formattedSender(sender: TProfileInput['sender']): string {
  return formatFrom(sender.name, sender.address)
}

export function senderProblem(address: string, senderDomains: readonly string[]): string | null {
  if (senderDomains.length === 0)
    return 'SENDER_DOMAINS in wrangler.jsonc is empty, so sending is disabled'
  if (isAllowedSender(address, senderDomains)) return null
  return `email.from must be a sending address at ${senderDomains.join(' or ')} (see SENDER_DOMAINS)`
}
