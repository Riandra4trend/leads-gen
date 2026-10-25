import { z } from 'zod'

export const SUPPRESSION_REASON_VALUES = ['manual', 'bounce', 'complaint', 'provider'] as const

export const identitiesSearchSchema = z.object({
  id: z.string().optional(),
})

export const suppressionsSearchSchema = z.object({
  q: z.string().optional(),
  reason: z.enum(SUPPRESSION_REASON_VALUES).optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
})

export type TIdentitiesSearch = z.infer<typeof identitiesSearchSchema>
export type TSuppressionsSearch = z.infer<typeof suppressionsSearchSchema>
