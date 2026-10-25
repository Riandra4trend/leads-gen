import type { QueryClient } from '@tanstack/react-query'
import { redirect } from '@tanstack/react-router'
import { hasCapability, settingsQueryOptions } from '@/apis/settings/hooks'
import type { TCapability, TSettings } from '@/apis/settings/types'

type TGuardContext = { context: { queryClient: QueryClient } }

export async function loadSettings(queryClient: QueryClient): Promise<TSettings | null> {
  try {
    return await queryClient.ensureQueryData(settingsQueryOptions)
  } catch {
    return null
  }
}

export function requireCapability(name: TCapability) {
  return async ({ context }: TGuardContext) => {
    const settings = await loadSettings(context.queryClient)
    if (!hasCapability(settings, name)) {
      throw redirect({ to: '/explore' })
    }
  }
}
