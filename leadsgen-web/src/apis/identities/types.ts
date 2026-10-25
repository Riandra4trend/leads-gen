export type TIdentity = {
  id: string
  address: string
  display_name: string | null
  signature: string
  is_default: boolean
  created_at: string
  updated_at: string
}

export type TIdentitiesResponse = {
  data: TIdentity[]
}

export type TIdentityInput = {
  address: string
  display_name?: string | null
  signature?: string
  is_default?: boolean
}

export type TIdentityUpdate = Omit<TIdentityInput, 'address'>
