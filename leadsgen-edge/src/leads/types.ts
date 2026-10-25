import type { PageRequest, Paginated } from '../lib/pagination'

export type ApplicationStatus = 'APPLIED' | 'SKIPPED' | 'FAILED_NO_CONTACT'

export const APPLICATION_STATUSES: readonly ApplicationStatus[] = [
  'APPLIED',
  'SKIPPED',
  'FAILED_NO_CONTACT',
]

export type Startup = {
  slug: string
  name: string
  website: string | null
  batch: string
  team_size: number | null
  industries: string[]
  one_liner: string
  tags: string[]
  description: string
}

export type Founder = { full_name: string; title: string | null }

export type ContactOrigin = 'scraped' | 'guessed'

export type Contact = { email: string; founder: Founder | null; origin: ContactOrigin }

export type Application = {
  id: number
  yc_slug: string
  company_name: string
  website: string | null
  contact_email: string | null
  status: ApplicationStatus
  applied_at: string
}

export type NewApplication = {
  yc_slug: string
  company_name: string
  website: string | null
  contact_email: string | null
  status: ApplicationStatus
}

export type TeamSizeRange = { min: number; max: number }

export type HuntCriteria = {
  batch: string
  team_size: TeamSizeRange
  industry: string | null
  limit: number | null
  dry_run: boolean
}

export type Highlight = { text: string; keywords: string[]; pinned: boolean }

export type HighlightMatch = { text: string; score: number; matched: string[]; pinned: boolean }

export type Applicant = {
  name: string
  email: string
  portfolio: string | null
  highlights: Highlight[]
  max_highlights: number
}

export type EmailTemplate = { subject: string; body: string }

export type EmailPreview = { to: string; subject: string; body: string }

export type OutgoingEmail = {
  to: string
  replyTo: string | null
  subject: string
  body: string
  attachments: { filename: string }[]
}

export type HuntOutcomeKind =
  | 'already_processed'
  | 'skipped_no_website'
  | 'no_contact'
  | 'previewed'
  | 'applied'
  | 'send_failed'

// Serialized like the Rust adjacently tagged enum: unit variants carry no `detail` key at all.
export type HuntOutcome =
  { kind: Exclude<HuntOutcomeKind, 'send_failed'> } | { kind: 'send_failed'; detail: string }

export type HuntEvent = {
  slug: string
  company_name: string
  outcome: HuntOutcome
  contact: Contact | null
  email: EmailPreview | null
}

export type HuntReport = {
  discovered: number
  already_processed: number
  skipped_no_website: number
  no_contact: number
  previewed: number
  applied: number
  send_failed: number
  daily_limit_reached: boolean
}

export type HuntRun = {
  running: boolean
  criteria: HuntCriteria | null
  discovered: number | null
  events: HuntEvent[]
  report: HuntReport | null
  error: string | null
}

export type StatusSummary = {
  total: number
  applied: number
  skipped: number
  failed_no_contact: number
}

export type BatchInfo = { slug: string; name: string; count: number }

export type DirectoryEntry = { startup: Startup; status: ApplicationStatus | null }

export type StartupInsight = {
  startup: Startup
  highlights: HighlightMatch[]
  founders: Founder[]
  contact: Contact | null
  email: EmailPreview
  status: ApplicationStatus | null
}

export type ExploreResult = Paginated<DirectoryEntry> & { batch_total: number; tracked: number }

export type SortDirection = 'asc' | 'desc'
export type ExploreSort = 'name' | 'team_size'
export type ApplicationSort = 'applied_at' | 'company_name' | 'status'

export type ExploreQuery = {
  search: string | null
  hideContacted: boolean
  sort: ExploreSort | null
  direction: SortDirection
  page: PageRequest
}

export type ApplicationQuery = {
  status: ApplicationStatus | null
  search: string | null
  sort: ApplicationSort
  direction: SortDirection
  page: PageRequest
}

export function outcomeOf(kind: HuntOutcomeKind, detail: string | null): HuntOutcome {
  return kind === 'send_failed' ? { kind, detail: detail ?? '' } : { kind }
}

export function newApplicationFor(
  startup: Startup,
  contactEmail: string | null,
  status: ApplicationStatus,
): NewApplication {
  return {
    yc_slug: startup.slug,
    company_name: startup.name,
    website: startup.website,
    contact_email: contactEmail,
    status,
  }
}
