import type { TAttachmentMeta } from '@/apis/attachments/types'
import type { TUserRef } from '@/types/user'

export type THighlight = {
  text: string
  keywords: string[]
  pinned: boolean
}

export type TResume = TAttachmentMeta & { uploaded_at: string }

export type TProfile = {
  applicant: {
    name: string
    email: string
    portfolio: string | null
    max_highlights: number
    highlights: THighlight[]
  }
  template: { subject: string; body: string }
  outreach: { daily_limit: number; min_delay_secs: number; max_delay_secs: number }
  sender: { address: string; name: string | null }
  resume: TResume | null
  variables: string[]
  version: number
  updated_at: string | null
  updated_by: TUserRef
}

export type TProfileInput = Omit<
  TProfile,
  'resume' | 'variables' | 'updated_at' | 'updated_by' | 'version'
>

export type TProfileUpdate = TProfileInput & { version: number }
