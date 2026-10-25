import { createFileRoute } from '@tanstack/react-router'
import { SettingsLayout } from '@/components/features/settings/settings-layout'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/settings')({
  beforeLoad: requireCapability('auth'),
  component: SettingsLayout,
})
