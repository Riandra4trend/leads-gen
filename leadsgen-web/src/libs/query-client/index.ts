import { QueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'

const NO_RETRY_STATUSES = [401, 403]

export function shouldRetry(failureCount: number, error: unknown): boolean {
  return (
    failureCount < 1 &&
    !(isAxiosError(error) && NO_RETRY_STATUSES.includes(error.response?.status ?? 0))
  )
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: shouldRetry,
      refetchOnWindowFocus: false,
    },
  },
})
