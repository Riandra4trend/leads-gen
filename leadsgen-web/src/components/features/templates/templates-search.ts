import { z } from 'zod'

export const templatesSearchSchema = z.object({
  q: z.string().optional(),
  sort: z.enum(['name', 'updated_at']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  page: z.coerce.number().int().min(1).optional(),
  per_page: z.coerce.number().int().min(1).max(100).optional(),
  id: z.string().optional(),
})

export type TTemplatesSearch = z.infer<typeof templatesSearchSchema>
