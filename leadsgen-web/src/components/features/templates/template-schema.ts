import { z } from 'zod'

export const MAX_TEMPLATE_NAME = 120
export const MAX_TEMPLATE_SUBJECT = 998
export const MAX_TEMPLATE_BODY = 100_000

export const templateSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Name the template')
    .max(MAX_TEMPLATE_NAME, `Use at most ${MAX_TEMPLATE_NAME} characters`),
  subject: z.string().max(MAX_TEMPLATE_SUBJECT, `Use at most ${MAX_TEMPLATE_SUBJECT} characters`),
  body: z.string().max(MAX_TEMPLATE_BODY, 'The message is too long'),
})

export type TTemplateDraft = z.infer<typeof templateSchema>

export const EMPTY_TEMPLATE: TTemplateDraft = { name: '', subject: '', body: '' }

export function copyName(name: string): string {
  return `${name} (copy)`.slice(0, MAX_TEMPLATE_NAME)
}
