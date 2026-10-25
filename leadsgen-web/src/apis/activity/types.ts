import type { TListResponse } from '@/types/pagination'
import type { TUserRef } from '@/types/user'

export type TActivityCategory = 'auth' | 'mail' | 'inbox' | 'campaign' | 'outreach' | 'settings'

export type TActivityActorType = 'user' | 'system' | 'webhook'

export type TActivity = {
  id: number
  at: string
  action: string
  category: string
  summary: string
  actor_type: TActivityActorType
  actor: TUserRef
  subject_type: string | null
  subject_id: string | null
  detail: Record<string, unknown> | null
}

export type TActivityParams = {
  category?: TActivityCategory
  actor_user_id?: string
  subject_type?: string
  subject_id?: string
  per_page?: number
}

export type TActivityResponse = TListResponse<TActivity>
