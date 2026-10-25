import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useCapability } from '@/apis/settings/hooks'
import { settingsKeys } from '@/apis/settings/keys'
import { mailSettingsKeys } from './keys'
import { mailSettingsService } from './service'
import type { TMailConfigInput } from './types'

export function useMailConfig() {
  const enabled = useCapability('mail')
  return useQuery({
    queryKey: mailSettingsKeys.config(),
    queryFn: () => mailSettingsService.getConfig().then((res) => res.data),
    enabled,
  })
}

export function useQuota() {
  const enabled = useCapability('mail')
  return useQuery({
    queryKey: mailSettingsKeys.quota(),
    queryFn: () => mailSettingsService.getQuota().then((res) => res.data),
    enabled,
  })
}

export function useUpdateMailConfig() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: TMailConfigInput) =>
      mailSettingsService.updateConfig(input).then((res) => res.data),
    onSuccess: (config) => {
      queryClient.setQueryData(mailSettingsKeys.config(), config)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: mailSettingsKeys.all }),
        queryClient.invalidateQueries({ queryKey: settingsKeys.all }),
      ])
    },
  })
}
