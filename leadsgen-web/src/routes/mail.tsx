import { Outlet, createFileRoute } from '@tanstack/react-router'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/mail')({
  beforeLoad: requireCapability('mail'),
  component: Outlet,
})
