import { greetedFounder, renderOutreach } from './personalization'
import type { ProfileSnapshot } from './ports'
import type { EmailPreview, Founder, OutgoingEmail, Startup } from './types'

// Rust `compose_email`: greet the contact's founder (or the only founder), render the template,
// reply to the applicant, attach the resume when there is one.
export function composeEmail(
  profile: ProfileSnapshot,
  startup: Startup,
  founders: readonly Founder[],
  recipient: string,
  contactFounder: Founder | null,
): OutgoingEmail {
  const founder = greetedFounder(contactFounder, founders)
  const { subject, body } = renderOutreach(profile.template, startup, founder, profile.applicant)
  return {
    to: recipient,
    replyTo: profile.applicant.email,
    subject,
    body,
    attachments: profile.resume === null ? [] : [{ filename: profile.resume.filename }],
  }
}

export function previewOf(email: OutgoingEmail): EmailPreview {
  return { to: email.to, subject: email.subject, body: email.body }
}
