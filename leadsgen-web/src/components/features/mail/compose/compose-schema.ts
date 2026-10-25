import { z } from 'zod'
import { isDateTimeLocalValue } from '@/libs/datetime'
import { isAllowedSender, parseAddress } from '@/libs/email-address'

export const MAX_RECIPIENTS = 10
export const MAX_SUBJECT_LENGTH = 998
export const MAX_BODY_LENGTH = 200_000
export const MAX_ATTACHMENTS = 5
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
export const MAX_TOTAL_ATTACHMENT_BYTES = 10 * 1024 * 1024

const SCHEDULE_GRACE_MS = 30_000
const MAX_SCHEDULE_MS = 90 * 24 * 60 * 60_000
const PLACEHOLDER = /\{\{\s*[\w.-]+\s*\}\}/

const recipientList = z
  .array(z.string())
  .refine((entries) => entries.every((entry) => parseAddress(entry) !== null), {
    message: 'Fix or remove the invalid addresses',
  })

const attachmentSchema = z.object({
  id: z.string(),
  filename: z.string(),
  content_type: z.string(),
  size_bytes: z.number(),
})

function senderMessage(domains: readonly string[]): string {
  if (domains.length === 0) {
    return 'No sender domain is configured, so sending is disabled'
  }
  return `Send from a lowercase address on ${domains.join(', ')}`
}

export function composeSchema(domains: readonly string[]) {
  return z
    .object({
      from_address: z
        .string()
        .refine((address) => isAllowedSender(address, domains), senderMessage(domains)),
      from_name: z.string().max(100, 'Use at most 100 characters'),
      to: recipientList.min(1, 'Add at least one recipient'),
      cc: recipientList,
      bcc: recipientList,
      subject: z
        .string()
        .trim()
        .min(1, 'Subject is required')
        .max(MAX_SUBJECT_LENGTH, `Use at most ${MAX_SUBJECT_LENGTH} characters`),
      body_text: z
        .string()
        .trim()
        .min(1, 'Body is required')
        .max(MAX_BODY_LENGTH, 'The message is too long'),
      attachments: z
        .array(attachmentSchema)
        .max(MAX_ATTACHMENTS, `Attach at most ${MAX_ATTACHMENTS} files`)
        .refine(
          (files) =>
            files.reduce((total, file) => total + file.size_bytes, 0) <= MAX_TOTAL_ATTACHMENT_BYTES,
          'Attachments must total 10 MB or less',
        ),
    })
    .refine((value) => value.to.length + value.cc.length + value.bcc.length <= MAX_RECIPIENTS, {
      message: `Send to at most ${MAX_RECIPIENTS} recipients. Use a campaign for larger lists.`,
      path: ['to'],
    })
}

export function hasPlaceholders(...texts: string[]): boolean {
  return texts.some((text) => PLACEHOLDER.test(text))
}

export function scheduleProblem(localValue: string, now: number = Date.now()): string | null {
  if (!isDateTimeLocalValue(localValue)) {
    return 'Pick a date and time'
  }
  const at = new Date(localValue).getTime()
  if (at < now + SCHEDULE_GRACE_MS) {
    return 'Pick a time in the future'
  }
  if (at > now + MAX_SCHEDULE_MS) {
    return 'Pick a time within the next 90 days'
  }
  return null
}

export const scheduleSchema = z.object({
  at: z.string().superRefine((value, context) => {
    const problem = scheduleProblem(value)
    if (problem) {
      context.addIssue({ code: 'custom', message: problem })
    }
  }),
})
