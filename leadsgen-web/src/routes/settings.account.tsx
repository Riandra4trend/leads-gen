import { createFileRoute } from '@tanstack/react-router'
import { AccountPage } from '@/components/features/settings/account-page'

export const Route = createFileRoute('/settings/account')({
  component: AccountPage,
})
