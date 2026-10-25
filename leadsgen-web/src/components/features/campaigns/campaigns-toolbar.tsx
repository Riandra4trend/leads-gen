import { SearchIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { TCampaignStatus } from '@/apis/campaigns'
import { CardHeader } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { CAMPAIGN_STATUS_STYLES } from './campaign-status-badge'
import { CAMPAIGN_STATUSES } from './campaigns-search'

const ALL_STATUSES = 'ALL'

type TCampaignsToolbarProps = {
  search: string
  onSearchChange: (value: string) => void
  status?: TCampaignStatus
  onStatusChange: (status?: TCampaignStatus) => void
}

export function CampaignsToolbar({
  search,
  onSearchChange,
  status,
  onStatusChange,
}: TCampaignsToolbarProps) {
  const [draft, setDraft] = useState(search)
  const debounced = useDebouncedValue(draft)

  useEffect(() => {
    if (debounced.trim() !== search.trim()) {
      onSearchChange(debounced)
    }
  }, [debounced, search, onSearchChange])

  return (
    <CardHeader className="border-b py-4">
      <Field orientation="horizontal" className="flex-wrap gap-3">
        <InputGroup className="w-full sm:w-72">
          <InputGroupInput
            aria-label="Search campaigns"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search name or sender"
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        <Select
          value={status ?? ALL_STATUSES}
          onValueChange={(value) =>
            onStatusChange(CAMPAIGN_STATUSES.find((item) => item === value))
          }
        >
          <SelectTrigger className="w-40 shrink-0" aria-label="Filter by status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_STATUSES}>All statuses</SelectItem>
            {CAMPAIGN_STATUSES.map((item) => (
              <SelectItem key={item} value={item}>
                {CAMPAIGN_STATUS_STYLES[item].label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </CardHeader>
  )
}
