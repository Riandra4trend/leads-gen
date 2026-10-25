import { createFileRoute } from '@tanstack/react-router'
import { SendingPage } from '@/components/features/settings/sending-page'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/settings/sending')({
  beforeLoad: requireCapability('mail'),
  component: SendingPage,
})
