import { z } from 'zod'

export const changePasswordSchema = z
  .object({
    current_password: z.string().min(1, 'Enter your current password'),
    new_password: z
      .string()
      .min(12, 'Use at least 12 characters')
      .max(256, 'Use at most 256 characters'),
    confirm: z.string(),
  })
  .refine((value) => value.confirm === value.new_password, {
    message: 'The passwords do not match',
    path: ['confirm'],
  })

export type TChangePassword = z.infer<typeof changePasswordSchema>
