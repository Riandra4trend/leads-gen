import { PlusIcon, SearchIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CardHeader } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { useDebouncedValue } from '@/hooks/use-debounced-value'

type TTemplatesToolbarProps = {
  search: string
  onSearchChange: (value: string) => void
  onCreate: () => void
}

export function TemplatesToolbar({ search, onSearchChange, onCreate }: TTemplatesToolbarProps) {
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
            aria-label="Search templates"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Search name or subject"
          />
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
        </InputGroup>
        <Button className="sm:ml-auto" onClick={onCreate}>
          <PlusIcon />
          New template
        </Button>
      </Field>
    </CardHeader>
  )
}
