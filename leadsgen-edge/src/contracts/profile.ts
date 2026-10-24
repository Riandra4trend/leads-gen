import { z } from 'zod'

export const OUTREACH_TEMPLATE_VARIABLES = [
  'founder_first_name',
  'founder_name',
  'company_name',
  'industry',
  'one_liner',
  'one_liner_clause',
  'highlights',
  'batch',
  'applicant_name',
  'applicant_first_name',
  'applicant_email',
  'portfolio',
] as const

export type THighlightInput = { text: string; keywords: string[]; pinned: boolean }

export type TProfileInput = {
  applicant: {
    name: string
    email: string
    portfolio: string | null
    max_highlights: number
    highlights: THighlightInput[]
  }
  template: { subject: string; body: string }
  outreach: { daily_limit: number; min_delay_secs: number; max_delay_secs: number }
  sender: { address: string; name: string | null }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

const delaySecs = z.number().int().min(0).max(3600)

export const highlightSchema: z.ZodType<THighlightInput> = z.object({
  text: z
    .string()
    .min(1)
    .max(500)
    .refine((value) => value.trim() !== '', 'must not be blank'),
  keywords: z.array(z.string().max(40)).max(20),
  pinned: z.boolean(),
})

const profileInputObject = z.object({
  applicant: z.object({
    name: z.string().min(1).max(120),
    email: z.email().max(254),
    portfolio: z.string().max(2048).refine(isHttpUrl, 'must be an http(s) URL').nullable(),
    max_highlights: z.number().int().min(0).max(20),
    highlights: z.array(highlightSchema).max(50),
  }),
  template: z.object({
    subject: z.string().min(1).max(998),
    body: z.string().min(1).max(20_000),
  }),
  outreach: z
    .object({
      daily_limit: z.number().int().min(0).max(100),
      min_delay_secs: delaySecs,
      max_delay_secs: delaySecs,
    })
    .refine((value) => value.min_delay_secs <= value.max_delay_secs, {
      message: 'min_delay_secs must not exceed max_delay_secs',
      path: ['min_delay_secs'],
    }),
  sender: z.object({
    address: z
      .string()
      .max(254)
      .refine((value) => value === value.trim().toLowerCase(), 'must be lowercase'),
    name: z.string().max(100).nullable(),
  }),
})

export const profileInputSchema: z.ZodType<TProfileInput> = profileInputObject

export const profileUpdateSchema: z.ZodType<TProfileInput & { version: number }> =
  profileInputObject.extend({ version: z.number().int().min(1) })
