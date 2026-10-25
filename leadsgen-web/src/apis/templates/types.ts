import type { TListResponse, TPageParams } from '@/types/pagination'
import type { TUserRef } from '@/types/user'

export type TTemplate = {
  id: string
  name: string
  subject: string
  body: string
  variables: string[]
  version: number
  created_by: TUserRef
  updated_by: TUserRef
  created_at: string
  updated_at: string
}

export type TTemplateSort = 'name' | 'updated_at'

export type TTemplateParams = TPageParams & { sort?: TTemplateSort }

export type TTemplatesResponse = TListResponse<TTemplate>

export type TTemplateInput = Pick<TTemplate, 'name' | 'subject' | 'body'>

export type TTemplateUpdate = TTemplateInput & { version: number }
