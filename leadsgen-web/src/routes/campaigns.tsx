import { Outlet, createFileRoute } from '@tanstack/react-router'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/campaigns')({
  beforeLoad: requireCapability('campaigns'),
  component: Outlet,
})
