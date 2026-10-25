import { composeEmail, previewOf } from './compose'
import { highlightsFor } from './personalization'
import type { ApplicationRepository, ContactFinder, FounderSource, ProfileSnapshot } from './ports'
import { isBlank } from './text'
import type { Contact, Founder, Startup, StartupInsight } from './types'

export type InspectPorts = {
  founders: FounderSource
  contacts: ContactFinder
  repository: Pick<ApplicationRepository, 'find'>
}

// Founder and contact failures are swallowed exactly as in Rust; nothing is written.
export async function lookupFoundersAndContact(
  startup: Startup,
  ports: Pick<InspectPorts, 'founders' | 'contacts'>,
): Promise<{ founders: Founder[]; contact: Contact | null }> {
  const hasWebsite = !isBlank(startup.website)
  if (hasWebsite) ports.contacts.prefetch?.(startup)
  const founders = await ports.founders.founders(startup).catch((): Founder[] => [])
  const contact = hasWebsite
    ? await ports.contacts.find(startup, founders).catch((): Contact | null => null)
    : null
  return { founders, contact }
}

export async function inspect(
  startup: Startup,
  profile: ProfileSnapshot,
  ports: InspectPorts,
): Promise<StartupInsight> {
  const { founders, contact } = await lookupFoundersAndContact(startup, ports)
  const email = composeEmail(
    profile,
    startup,
    founders,
    contact?.email ?? '',
    contact?.founder ?? null,
  )
  const status = (await ports.repository.find(startup.slug))?.status ?? null
  return {
    startup,
    highlights: highlightsFor(profile.applicant, startup),
    founders,
    contact,
    email: previewOf(email),
    status,
  }
}
