import { queryOptions, useQuery } from '@tanstack/react-query'
import { settingsKeys } from './keys'
import { settingsService } from './service'
import type { TCapability, TSettings } from './types'

export const settingsQueryOptions = queryOptions({
  queryKey: settingsKeys.all,
  queryFn: () => settingsService.get().then((res) => res.data),
  staleTime: 30_000,
})

export function useSettings() {
  return useQuery(settingsQueryOptions)
}

export function hasCapability(settings: TSettings | null | undefined, name: TCapability): boolean {
  const capabilities = settings?.capabilities
  return Array.isArray(capabilities) && capabilities.includes(name)
}

export function useCapability(name: TCapability): boolean {
  const { data } = useSettings()
  return hasCapability(data, name)
}
