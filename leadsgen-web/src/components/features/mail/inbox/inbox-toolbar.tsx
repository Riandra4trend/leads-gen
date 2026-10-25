import { SearchIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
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
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useDebouncedValue } from '@/hooks/use-debounced-value'
import { INBOX_VIEWS, type TInboxViewValue } from './inbox-search'

const ANY_ADDRESS = 'ALL'

const VIEW_LABELS: Record<TInboxViewValue, string> = {
  inbox: 'Inbox',
  unread: 'Unread',
  archived: 'Archived',
  all: 'All',
}

type TInboxToolbarProps = {
  view: TInboxViewValue
  onViewChange: (view: TInboxViewValue) => void
  search: string
  onSearchChange: (value: string) => void
  to?: string
  addresses: string[]
  onToChange: (to?: string) => void
}

export function InboxToolbar({
  view,
  onViewChange,
  search,
  onSearchChange,
  to,
  addresses,
  onToChange,
}: TInboxToolbarProps) {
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
        <Tabs
          value={view}
          onValueChange={(value) => {
            const next = INBOX_VIEWS.find((item) => item === value)
            if (next) {
              onViewChange(next)
            }
          }}
        >
          <TabsList variant="line">
            {INBOX_VIEWS.map((item) => (
              <TabsTrigger key={item} value={item}>
                {VIEW_LABELS[item]}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <InputGroup className="w-full sm:w-72">
          <InputGroupInput
            aria-label="Search the inbox"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search subject or sender"
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        <Select
          value={to ?? ANY_ADDRESS}
          onValueChange={(value) => onToChange(value === ANY_ADDRESS ? undefined : value)}
        >
          <SelectTrigger className="w-full sm:w-60" aria-label="Filter by recipient address">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY_ADDRESS}>Sent to any address</SelectItem>
            {addresses.map((address) => (
              <SelectItem key={address} value={address}>
                {address}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </CardHeader>
  )
}
