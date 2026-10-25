import { legacy } from '../../src/lib/errors'
import type { InMemoryMailer } from '../../src/leads/hunt-core'
import type {
  ApplicationRepository,
  ContactFinder,
  FounderSource,
  HuntPorts,
  StartupDirectory,
} from '../../src/leads/ports'
import type {
  Application,
  ApplicationStatus,
  Founder,
  NewApplication,
  OutgoingEmail,
  Startup,
} from '../../src/leads/types'

// One-to-one ports of the fakes in leadsgen-core/tests/hunt_usecase.rs.

export function fixedDirectory(startups: Startup[]): StartupDirectory {
  return {
    batches: async () => [{ slug: 'winter-2024', name: 'Winter 2024', count: startups.length }],
    fetch: async () => [...startups],
  }
}

export function fixedFounders(founders: Record<string, Founder[]>): FounderSource {
  return { founders: async (startup) => founders[startup.slug] ?? [] }
}

export function fixedContacts(contacts: Record<string, string>): ContactFinder {
  return {
    find: async (startup, founders) => {
      const email = contacts[startup.slug]
      return email === undefined ? null : { email, founder: founders[0] ?? null, origin: 'scraped' }
    },
  }
}

// `record` appends (no upsert), ids count up, and "applied today" is always 0, as in Rust.
export class MemoryRepository implements ApplicationRepository {
  rows: Application[] = []

  static seeded(slug: string): MemoryRepository {
    const repository = new MemoryRepository()
    repository.rows.push({
      id: 1,
      yc_slug: slug,
      company_name: slug,
      website: null,
      contact_email: null,
      status: 'APPLIED',
      applied_at: '2026-01-01 00:00:00',
    })
    return repository
  }

  statuses(): [string, ApplicationStatus][] {
    return this.rows.map((row) => [row.yc_slug, row.status])
  }

  async find(slug: string) {
    return this.rows.find((row) => row.yc_slug === slug) ?? null
  }

  async exists(slug: string) {
    return this.rows.some((row) => row.yc_slug === slug)
  }

  async record(entry: NewApplication) {
    this.rows.push({ id: this.rows.length + 1, ...entry, applied_at: '2026-01-01 00:00:00' })
  }

  async list(status: ApplicationStatus | null) {
    return this.rows.filter((row) => status === null || row.status === status)
  }

  async countAppliedToday() {
    return 0
  }

  async reset(slug: string | null) {
    const before = this.rows.length
    this.rows = this.rows.filter((row) => slug !== null && row.yc_slug !== slug)
    return before - this.rows.length
  }
}

export type RecordingMailer = InMemoryMailer & { sent: OutgoingEmail[] }

export function recordingMailer(failingRecipient: string | null = null): RecordingMailer {
  const sent: OutgoingEmail[] = []
  return {
    sent,
    send: async (email) => {
      if (email.to === failingRecipient) throw legacy.mailer('rejected')
      sent.push(email)
    },
  }
}

export function memoryPorts(
  repository: ApplicationRepository,
  founders: Record<string, Founder[]>,
  contacts: Record<string, string>,
  suppressed: string[] = [],
): HuntPorts {
  return {
    founders: fixedFounders(founders),
    contacts: fixedContacts(contacts),
    repository,
    suppression: { isSuppressed: async (address) => suppressed.includes(address) },
  }
}
