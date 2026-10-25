import type {
  Applicant,
  Application,
  ApplicationStatus,
  BatchInfo,
  Contact,
  EmailTemplate,
  Founder,
  HuntCriteria,
  NewApplication,
  Startup,
} from './types'

export type StartupDirectory = {
  batches(): Promise<BatchInfo[]>
  // Filtered by size and industry, in directory (source) order.
  fetch(criteria: HuntCriteria): Promise<Startup[]>
}

export type FounderSource = { founders(startup: Startup): Promise<Founder[]> }

export type ContactFinder = {
  find(startup: Startup, founders: Founder[]): Promise<Contact | null>
  // Lets the website base page load while the founders request is still in flight.
  prefetch?(startup: Startup): void
}

export type ApplicationRepository = {
  find(slug: string): Promise<Application | null>
  exists(slug: string): Promise<boolean>
  record(entry: NewApplication): Promise<void>
  list(status: ApplicationStatus | null): Promise<Application[]>
  countAppliedToday(day: string): Promise<number>
  reset(slug: string | null): Promise<number>
}

export type ResumeRef = {
  attachmentId: string
  filename: string
  contentType: string
  sizeBytes: number
  uploadedAt: number
}

export type ProfileSnapshot = {
  applicant: Applicant
  template: EmailTemplate
  dailyLimit: number
  senderAddress: string
  senderName: string | null
  resume: ResumeRef | null
  version: number
}

export type ProfileReader = { snapshot(): Promise<ProfileSnapshot> }

export type SuppressionCheck = { isSuppressed(address: string): Promise<boolean> }

export type HuntPorts = {
  founders: FounderSource
  contacts: ContactFinder
  repository: ApplicationRepository
  suppression: SuppressionCheck
}
