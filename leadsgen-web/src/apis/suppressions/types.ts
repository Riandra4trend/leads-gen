import type { TListResponse, TPageParams } from '@/types/pagination'
import type { TUserRef } from '@/types/user'

export type TSuppressionReason = 'manual' | 'bounce' | 'complaint' | 'provider'

export type TSuppression = {
  address: string
  reason: TSuppressionReason
  detail: string | null
  source_message_id: string | null
  created_by: TUserRef
  created_at: string
}

export type TSuppressionParams = Omit<TPageParams, 'order'> & { reason?: TSuppressionReason }

export type TSuppressionsResponse = TListResponse<TSuppression>

export type TSuppressionInput = {
  address: string
  detail?: string | null
}
