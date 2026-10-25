import { apiClient } from '@/libs/axios'
import type { TIdentitiesResponse, TIdentity, TIdentityInput, TIdentityUpdate } from './types'

const identityPath = (id: string) => `/mail/identities/${encodeURIComponent(id)}`

export const identitiesService = {
  list: () => apiClient.get<TIdentitiesResponse>('/mail/identities'),
  create: (input: TIdentityInput) => apiClient.post<TIdentity>('/mail/identities', input),
  update: (id: string, input: TIdentityUpdate) =>
    apiClient.patch<TIdentity>(identityPath(id), input),
  remove: (id: string) => apiClient.delete(identityPath(id)),
}
