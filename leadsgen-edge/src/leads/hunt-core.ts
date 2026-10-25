import { legacy, LegacyError } from '../lib/errors'
import { composeEmail, previewOf } from './compose'
import { lookupFoundersAndContact } from './inspect'
import type { HuntPorts, ProfileSnapshot, StartupDirectory } from './ports'
import { isBlank, rustTrim } from './text'
import {
  newApplicationFor,
  type Contact,
  type HuntCriteria,
  type HuntEvent,
  type HuntOutcome,
  type HuntReport,
  type NewApplication,
  type OutgoingEmail,
  type Startup,
} from './types'

export type ProcessResult =
  | { kind: 'skipped_no_website'; record: NewApplication | null }
  | { kind: 'no_contact'; record: NewApplication | null }
  | { kind: 'previewed'; contact: Contact; email: OutgoingEmail }
  | { kind: 'composed'; contact: Contact; email: OutgoingEmail }

// Rust `process()` steps 1 to 6. The live send is left to the caller: the cron step hands the
// composed email to the pipeline, the in-memory driver to its mailer. A suppressed contact counts
// as no contact (D6).
export async function processStartup(
  startup: Startup,
  dryRun: boolean,
  profile: ProfileSnapshot,
  ports: Pick<HuntPorts, 'founders' | 'contacts' | 'suppression'>,
): Promise<ProcessResult> {
  if (isBlank(startup.website)) {
    return {
      kind: 'skipped_no_website',
      record: dryRun ? null : newApplicationFor(startup, null, 'SKIPPED'),
    }
  }
  const { founders, contact } = await lookupFoundersAndContact(startup, ports)
  if (contact === null || (await ports.suppression.isSuppressed(contact.email))) {
    return {
      kind: 'no_contact',
      record: dryRun ? null : newApplicationFor(startup, null, 'FAILED_NO_CONTACT'),
    }
  }
  const email = composeEmail(profile, startup, founders, contact.email, contact.founder)
  return { kind: dryRun ? 'previewed' : 'composed', contact, email }
}

// Rust `HuntUseCase::validate`, in Rust order.
export function validateHunt(criteria: HuntCriteria, profile: ProfileSnapshot | null): void {
  if (rustTrim(criteria.batch) === '') throw legacy.invalidInput('batch must not be empty')
  if (criteria.dry_run || profile === null) return
  if (profile.resume === null) {
    throw legacy.invalidInput('a resume attachment is required unless running with dry run')
  }
  if (profile.dailyLimit === 0) {
    throw legacy.invalidInput('daily limit is zero, nothing can be sent')
  }
}

export function emptyReport(discovered: number): HuntReport {
  return {
    discovered,
    already_processed: 0,
    skipped_no_website: 0,
    no_contact: 0,
    previewed: 0,
    applied: 0,
    send_failed: 0,
    daily_limit_reached: false,
  }
}

export function register(report: HuntReport, outcome: HuntOutcome): void {
  report[outcome.kind] += 1
}

export type InMemoryMailer = { send(email: OutgoingEmail): Promise<void> }

export type HuntProgress = {
  onDiscovered(count: number): void
  onEvent(event: HuntEvent): void
}

export type InMemoryHunt = {
  criteria: HuntCriteria
  directory: StartupDirectory
  ports: HuntPorts
  mailer: InMemoryMailer
  profile: ProfileSnapshot
  day: string
  pace(): Promise<void> | void
  progress?: HuntProgress
}

function event(
  startup: Startup,
  outcome: HuntOutcome,
  contact: Contact | null,
  email: OutgoingEmail | null,
): HuntEvent {
  return {
    slug: startup.slug,
    company_name: startup.name,
    outcome,
    contact,
    email: email === null ? null : previewOf(email),
  }
}

// A line-by-line driver of Rust `HuntUseCase::execute` over the same functions the cron step uses,
// so the Rust use-case tests port unchanged (`pace` stands in for the random delay).
export async function runHuntInMemory(hunt: InMemoryHunt): Promise<HuntReport> {
  const { criteria, ports, profile } = hunt
  validateHunt(criteria, profile)
  const startups = await hunt.directory.fetch(criteria)
  hunt.progress?.onDiscovered(startups.length)
  const report = emptyReport(startups.length)
  let remaining = criteria.dry_run
    ? null
    : Math.max(0, profile.dailyLimit - (await ports.repository.countAppliedToday(hunt.day)))
  let processed = 0
  let pendingDelay = false

  for (const startup of startups) {
    if (criteria.limit !== null && processed >= criteria.limit) break
    if (await ports.repository.exists(startup.slug)) {
      const skipped = event(startup, { kind: 'already_processed' }, null, null)
      register(report, skipped.outcome)
      hunt.progress?.onEvent(skipped)
      continue
    }
    if (remaining === 0) {
      report.daily_limit_reached = true
      break
    }
    if (pendingDelay) await hunt.pace()

    const result = await processStartup(startup, criteria.dry_run, profile, ports)
    let processedEvent: HuntEvent
    if (result.kind === 'skipped_no_website' || result.kind === 'no_contact') {
      if (result.record !== null) await ports.repository.record(result.record)
      processedEvent = event(startup, { kind: result.kind }, null, null)
    } else if (result.kind === 'previewed') {
      processedEvent = event(startup, { kind: 'previewed' }, result.contact, result.email)
    } else {
      let outcome: HuntOutcome
      try {
        await hunt.mailer.send(result.email)
        outcome = { kind: 'applied' }
      } catch (error) {
        if (!(error instanceof LegacyError)) throw error
        outcome = { kind: 'send_failed', detail: error.message }
      }
      if (outcome.kind === 'applied') {
        await ports.repository.record(newApplicationFor(startup, result.contact.email, 'APPLIED'))
        remaining = remaining === null ? null : Math.max(0, remaining - 1)
      }
      processedEvent = event(startup, outcome, result.contact, result.email)
    }
    register(report, processedEvent.outcome)
    hunt.progress?.onEvent(processedEvent)
    processed += 1
    pendingDelay = true
  }
  return report
}
