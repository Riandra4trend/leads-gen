import { createFileRoute, redirect } from '@tanstack/react-router'
import { hasCapability } from '@/apis/settings'
import { loadSettings } from '@/libs/capabilities'

export const Route = createFileRoute('/mail/')({
  beforeLoad: async ({ context }) => {
    const settings = await loadSettings(context.queryClient)
    throw redirect({ to: hasCapability(settings, 'inbox') ? '/mail/inbox' : '/mail/sent' })
  },
})
