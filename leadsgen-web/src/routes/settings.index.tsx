import { createFileRoute, redirect } from '@tanstack/react-router'
import { hasCapability } from '@/apis/settings'
import { loadSettings } from '@/libs/capabilities'

export const Route = createFileRoute('/settings/')({
  beforeLoad: async ({ context }) => {
    const settings = await loadSettings(context.queryClient)
    throw redirect({
      to: hasCapability(settings, 'profile') ? '/settings/profile' : '/settings/account',
    })
  },
})
