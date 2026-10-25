import type { TMessageKind } from '@/apis/messages/types'
import type { TQuotaSummary } from '@/apis/settings/types'

export type TMailConfig = {
  daily_send_cap: number | null
  effective_daily_send_cap: number
  default_daily_send_cap: number
  max: 100
  version: number
}

export type TMailConfigInput = {
  daily_send_cap: number | null
  version: number
}

export type TQuota = TQuotaSummary & {
  by_kind: Record<TMessageKind, number>
  provider_detail: string | null
  kv: { writes_today: number; upload_ceiling: number; inbound_ceiling: number }
}
