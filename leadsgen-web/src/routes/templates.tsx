import { createFileRoute } from '@tanstack/react-router'
import { useCallback } from 'react'
import { TemplatesPage } from '@/components/features/templates/templates-page'
import {
  templatesSearchSchema,
  type TTemplatesSearch,
} from '@/components/features/templates/templates-search'
import { requireCapability } from '@/libs/capabilities'

export const Route = createFileRoute('/templates')({
  validateSearch: templatesSearchSchema,
  beforeLoad: requireCapability('templates'),
  component: TemplatesRoute,
})

function TemplatesRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  const onSearchChange = useCallback(
    (patch: Partial<TTemplatesSearch>) =>
      navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true }),
    [navigate],
  )
  return <TemplatesPage search={search} onSearchChange={onSearchChange} />
}
