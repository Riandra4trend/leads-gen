import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { useCapability } from '@/apis/settings/hooks'
import { settingsKeys } from '@/apis/settings/keys'
import { identityKeys } from './keys'
import { identitiesService } from './service'
import type { TIdentityInput, TIdentityUpdate } from './types'

const IDENTITIES_STALE_TIME = 5 * 60_000

export function useIdentities() {
  const enabled = useCapability('mail')
  return useQuery({
    queryKey: identityKeys.list(),
    queryFn: () => identitiesService.list().then((res) => res.data.data),
    enabled,
    staleTime: IDENTITIES_STALE_TIME,
  })
}

function useInvalidateIdentities() {
  const queryClient = useQueryClient()
  return useCallback(
    () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: identityKeys.all }),
        queryClient.invalidateQueries({ queryKey: settingsKeys.all }),
      ]),
    [queryClient],
  )
}

export function useCreateIdentity() {
  const invalidate = useInvalidateIdentities()
  return useMutation({
    mutationFn: (input: TIdentityInput) => identitiesService.create(input).then((res) => res.data),
    onSuccess: invalidate,
  })
}

export function useUpdateIdentity() {
  const invalidate = useInvalidateIdentities()
  return useMutation({
    mutationFn: ({ id, ...input }: TIdentityUpdate & { id: string }) =>
      identitiesService.update(id, input).then((res) => res.data),
    onSuccess: invalidate,
  })
}

export function useRemoveIdentity() {
  const invalidate = useInvalidateIdentities()
  return useMutation({
    mutationFn: (id: string) => identitiesService.remove(id).then(() => id),
    onSuccess: invalidate,
  })
}
