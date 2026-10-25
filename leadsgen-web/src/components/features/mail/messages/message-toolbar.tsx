import { SearchIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { TMailCounts, TMessageKind } from '@/apis/messages'
import { Badge } from '@/components/ui/badge'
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
import { MESSAGE_KINDS, SENT_TABS, type TSentTab } from './mail-search'
import type { TMessageListBox } from './message-columns'
import { KIND_LABELS } from './message-status-badge'

const ALL_KINDS = 'ALL'

type TMessageToolbarProps = {
  box: TMessageListBox
  counts: TMailCounts | undefined
  search: string
  onSearchChange: (value: string) => void
  kind?: TMessageKind
  onKindChange: (kind?: TMessageKind) => void
  onTabChange: (tab: TSentTab) => void
}

function KindFilter({
  value,
  onChange,
}: {
  value?: TMessageKind
  onChange: (kind?: TMessageKind) => void
}) {
  return (
    <Select
      value={value ?? ALL_KINDS}
      onValueChange={(next) => onChange(MESSAGE_KINDS.find((kind) => kind === next))}
    >
      <SelectTrigger className="w-40 shrink-0" aria-label="Filter by source">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_KINDS}>All sources</SelectItem>
        {MESSAGE_KINDS.map((kind) => (
          <SelectItem key={kind} value={kind}>
            {KIND_LABELS[kind]}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function MessageToolbar({
  box,
  counts,
  search,
  onSearchChange,
  kind,
  onKindChange,
  onTabChange,
}: TMessageToolbarProps) {
  const [draft, setDraft] = useState(search)
  const debounced = useDebouncedValue(draft)
  const sentTabs = box === 'sent' || box === 'outbox' || box === 'failed'

  useEffect(() => {
    if (debounced.trim() !== search.trim()) {
      onSearchChange(debounced)
    }
  }, [debounced, search, onSearchChange])

  return (
    <CardHeader className="border-b py-4">
      <Field orientation="horizontal" className="flex-wrap gap-3">
        {sentTabs && (
          <Tabs
            value={box}
            onValueChange={(value) => {
              const tab = SENT_TABS.find((item) => item === value)
              if (tab) {
                onTabChange(tab)
              }
            }}
          >
            <TabsList variant="line">
              <TabsTrigger value="sent">Sent</TabsTrigger>
              <TabsTrigger value="outbox">
                Outbox
                {Boolean(counts?.outbox) && <Badge variant="secondary">{counts?.outbox}</Badge>}
              </TabsTrigger>
              <TabsTrigger value="failed">
                Failed
                {Boolean(counts?.failed) && <Badge variant="destructive">{counts?.failed}</Badge>}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}
        <InputGroup className="w-full sm:w-72">
          <InputGroupInput
            aria-label="Search messages"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search subject or address"
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        {sentTabs && <KindFilter value={kind} onChange={onKindChange} />}
      </Field>
    </CardHeader>
  )
}
