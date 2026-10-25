import { z } from 'zod'
import type { THighlight, TProfile, TProfileUpdate } from '@/apis/profile'
import { isAllowedSender } from '@/libs/email-address'

export const MAX_APPLICANT_NAME = 120
export const MAX_PORTFOLIO = 2048
export const MAX_HIGHLIGHTS = 50
export const MAX_HIGHLIGHT_TEXT = 500
export const MAX_KEYWORDS = 20
export const MAX_KEYWORD_LENGTH = 40
export const MAX_TEMPLATE_SUBJECT = 998
export const MAX_TEMPLATE_BODY = 20_000
export const MAX_SENDER_NAME = 100
export const RESUME_EXTENSIONS = ['pdf', 'doc', 'docx', 'txt'] as const
export const MAX_RESUME_BYTES = 5 * 1024 * 1024

export type TProfileForm = {
  applicant: {
    name: string
    email: string
    portfolio: string
    max_highlights: number
    highlights: THighlight[]
  }
  template: { subject: string; body: string }
  outreach: { daily_limit: number; min_delay_secs: number; max_delay_secs: number }
  sender: { address: string; name: string }
}

export const NEW_HIGHLIGHT: THighlight = { text: '', keywords: [], pinned: false }

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function wholeNumber(min: number, max: number) {
  return z
    .number({ error: `Enter a number from ${min} to ${max}` })
    .int('Use a whole number')
    .min(min, `Use ${min} or more`)
    .max(max, `Use at most ${max}`)
}

function senderMessage(domains: readonly string[]): string {
  if (domains.length === 0) {
    return 'No sender domain is configured, so outreach cannot send'
  }
  return `Use a lowercase address on ${domains.join(', ')}`
}

export function profileSchema(domains: readonly string[]) {
  return z.object({
    applicant: z.object({
      name: z
        .string()
        .trim()
        .min(1, 'Enter your name')
        .max(MAX_APPLICANT_NAME, `Use at most ${MAX_APPLICANT_NAME} characters`),
      email: z.email('Enter a valid email address').max(254, 'Use at most 254 characters'),
      portfolio: z
        .string()
        .max(MAX_PORTFOLIO, `Use at most ${MAX_PORTFOLIO} characters`)
        .refine(
          (value) => value.trim() === '' || isHttpUrl(value.trim()),
          'Use a link that starts with http:// or https://',
        ),
      max_highlights: wholeNumber(0, 20),
      highlights: z
        .array(
          z.object({
            text: z
              .string()
              .max(MAX_HIGHLIGHT_TEXT, `Use at most ${MAX_HIGHLIGHT_TEXT} characters`)
              .refine((value) => value.trim() !== '', 'Write the highlight or remove it'),
            keywords: z
              .array(
                z
                  .string()
                  .max(MAX_KEYWORD_LENGTH, `Keep keywords to ${MAX_KEYWORD_LENGTH} characters`),
              )
              .max(MAX_KEYWORDS, `Use at most ${MAX_KEYWORDS} keywords`),
            pinned: z.boolean(),
          }),
        )
        .max(MAX_HIGHLIGHTS, `Keep at most ${MAX_HIGHLIGHTS} highlights`),
    }),
    template: z.object({
      subject: z
        .string()
        .trim()
        .min(1, 'Write a subject')
        .max(MAX_TEMPLATE_SUBJECT, `Use at most ${MAX_TEMPLATE_SUBJECT} characters`),
      body: z
        .string()
        .trim()
        .min(1, 'Write the message')
        .max(MAX_TEMPLATE_BODY, 'The message is too long'),
    }),
    outreach: z.object({
      daily_limit: wholeNumber(0, 100),
      min_delay_secs: z.number(),
      max_delay_secs: z.number(),
    }),
    sender: z.object({
      address: z
        .string()
        .refine((address) => isAllowedSender(address, domains), senderMessage(domains)),
      name: z.string().max(MAX_SENDER_NAME, `Use at most ${MAX_SENDER_NAME} characters`),
    }),
  })
}

export function profileDefaults(profile: TProfile): TProfileForm {
  return {
    applicant: {
      name: profile.applicant.name,
      email: profile.applicant.email,
      portfolio: profile.applicant.portfolio ?? '',
      max_highlights: profile.applicant.max_highlights,
      highlights: profile.applicant.highlights,
    },
    template: { ...profile.template },
    outreach: { ...profile.outreach },
    sender: { address: profile.sender.address, name: profile.sender.name ?? '' },
  }
}

export function toProfileUpdate(values: TProfileForm, version: number): TProfileUpdate {
  return {
    applicant: {
      name: values.applicant.name.trim(),
      email: values.applicant.email.trim(),
      portfolio: values.applicant.portfolio.trim() || null,
      max_highlights: values.applicant.max_highlights,
      highlights: values.applicant.highlights.map((highlight) => ({
        text: highlight.text.trim(),
        keywords: highlight.keywords.map((keyword) => keyword.trim()).filter(Boolean),
        pinned: highlight.pinned,
      })),
    },
    template: { subject: values.template.subject, body: values.template.body },
    outreach: { ...values.outreach },
    sender: {
      address: values.sender.address.trim().toLowerCase(),
      name: values.sender.name.trim() || null,
    },
    version,
  }
}

export function sameProfileValues(a: TProfileForm, b: TProfileForm): boolean {
  return JSON.stringify(toProfileUpdate(a, 0)) === JSON.stringify(toProfileUpdate(b, 0))
}

export function sameProfileContent(a: TProfile, b: TProfile): boolean {
  return sameProfileValues(profileDefaults(a), profileDefaults(b))
}

export function toFormFieldPaths(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields).map(([path, message]) => [
      path.replace(/\.(\d+)(?=\.|$)/g, '[$1]'),
      message,
    ]),
  )
}

export function resumeProblem(file: { name: string; size: number }): string | null {
  const dot = file.name.lastIndexOf('.')
  const extension = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : ''
  if (!RESUME_EXTENSIONS.some((allowed) => allowed === extension)) {
    return 'Upload a .pdf, .doc, .docx or .txt file'
  }
  if (file.size > MAX_RESUME_BYTES) {
    return 'The resume must be 5 MB or less'
  }
  return null
}
