import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { applicationKeys } from '@/apis/applications/keys'
import { useCapability } from '@/apis/settings/hooks'
import { settingsKeys } from '@/apis/settings/keys'
import { startupKeys } from '@/apis/startups/hooks'
import { huntService } from './service'

const LEGACY_POLL_MS = 1500
const BACKGROUND_POLL_MS = 5000

export const huntKeys = {
  all: ['hunt'] as const,
  status: () => [...huntKeys.all, 'status'] as const,
}

export function useHuntRun() {
  const queryClient = useQueryClient()
  const background = useCapability('hunt_control')
  const interval = background ? BACKGROUND_POLL_MS : LEGACY_POLL_MS
  return useQuery({
    queryKey: huntKeys.status(),
    queryFn: async () => {
      const run = await huntService.status().then((res) => res.data)
      if (!run.running && run.report) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: applicationKeys.all }),
          queryClient.invalidateQueries({ queryKey: startupKeys.lists() }),
        ])
      }
      return run
    },
    refetchInterval: (query) => (query.state.data?.running ? interval : false),
  })
}

export function useStartHunt() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: huntService.start,
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: huntKeys.all }),
        queryClient.invalidateQueries({ queryKey: settingsKeys.all }),
      ]),
  })
}

export function useCancelHunt() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => huntService.cancel().then((res) => res.data),
    onSuccess: (run) => {
      queryClient.setQueryData(huntKeys.status(), run)
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: huntKeys.all }),
        queryClient.invalidateQueries({ queryKey: settingsKeys.all }),
        queryClient.invalidateQueries({ queryKey: applicationKeys.all }),
      ])
    },
  })
}
