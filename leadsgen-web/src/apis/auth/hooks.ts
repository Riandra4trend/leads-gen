import { useMutation, useQueryClient } from '@tanstack/react-query'
import { authService } from './service'
import type { TChangePasswordInput } from './types'

export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => authService.logout().then((res) => res.data),
    onSuccess: () => {
      queryClient.clear()
      window.location.assign('/login')
    },
  })
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (input: TChangePasswordInput) =>
      authService.changePassword(input).then((res) => res.data),
  })
}
