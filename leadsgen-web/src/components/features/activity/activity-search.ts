import { z } from 'zod'

export const ACTIVITY_CATEGORIES = [
  'auth',
  'mail',
  'inbox',
  'campaign',
  'outreach',
  'settings',
] as const

export const activitySearchSchema = z.object({
  category: z.enum(ACTIVITY_CATEGORIES).optional(),
  actor_user_id: z.string().optional(),
})

export type TActivitySearch = z.infer<typeof activitySearchSchema>
