import { createFileRoute } from '@tanstack/react-router'
import { ProfileSettingsPage } from '@/components/features/settings/profile-settings-page'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/settings/profile')({
  beforeLoad: requireCapability('profile'),
  component: ProfileSettingsPage,
})
