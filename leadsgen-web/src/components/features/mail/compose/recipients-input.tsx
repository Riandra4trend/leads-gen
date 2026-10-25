import { XIcon } from 'lucide-react'
import { useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { cn } from '@/lib/utils'
import { bareAddress, parseAddress, splitAddressList } from '@/libs/email-address'
import type { TFieldErrorItem } from '@/libs/form'

const COMMIT_KEYS = new Set(['Enter', ',', ';'])
const INVALID_CHIP = 'border-destructive/30 bg-destructive/10 text-destructive'

type TRecipientsInputProps = {
  id: string
  label: string
  value: string[]
  onChange: (value: string[]) => void
  errors: TFieldErrorItem[]
  action?: ReactNode
  autoFocus?: boolean
}

function recipientKey(entry: string): string {
  return bareAddress(entry) ?? entry.trim().toLowerCase()
}

export function mergeRecipients(current: string[], additions: string[]): string[] {
  const seen = new Set(current.map(recipientKey))
  const merged = [...current]
  for (const entry of additions) {
    const key = recipientKey(entry)
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(entry.trim())
    }
  }
  return merged
}

function isInsideQuotesOrBrackets(text: string): boolean {
  const quotes = (text.match(/"/g) ?? []).length
  return quotes % 2 === 1 || text.lastIndexOf('<') > text.lastIndexOf('>')
}

export function RecipientsInput({
  id,
  label,
  value,
  onChange,
  errors,
  action,
  autoFocus,
}: TRecipientsInputProps) {
  const [draft, setDraft] = useState('')
  const invalid = errors.length > 0

  const commit = (text: string) => {
    const entries = splitAddressList(text)
    if (entries.length > 0) {
      onChange(mergeRecipients(value, entries))
    }
    setDraft('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (COMMIT_KEYS.has(event.key)) {
      if (event.key !== 'Enter' && isInsideQuotesOrBrackets(draft)) {
        return
      }
      event.preventDefault()
      commit(draft)
      return
    }
    if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1))
    }
  }

  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text')
    if (splitAddressList(text).length > 1) {
      event.preventDefault()
      commit(`${draft},${text}`)
    }
  }

  return (
    <Field data-invalid={invalid}>
      <Field orientation="horizontal" className="justify-between gap-2">
        <FieldLabel htmlFor={id}>{label}</FieldLabel>
        {action}
      </Field>
      <div
        className={cn(
          'border-input dark:bg-input/30 focus-within:border-ring focus-within:ring-ring/50 flex min-h-8 w-full flex-wrap items-center gap-1 rounded-lg border px-1.5 py-1 transition-colors focus-within:ring-3',
          invalid && 'border-destructive ring-destructive/20 dark:ring-destructive/40',
        )}
      >
        {value.map((entry) => {
          const valid = parseAddress(entry) !== null
          return (
            <Badge
              key={entry}
              variant="outline"
              className={cn('h-6 max-w-full gap-1 pr-0.5 font-mono', !valid && INVALID_CHIP)}
              title={valid ? entry : `${entry} is not a valid address`}
            >
              <span className="truncate">{entry}</span>
              <button
                type="button"
                className="hover:bg-muted rounded-sm p-0.5"
                aria-label={`Remove ${entry}`}
                onClick={() => onChange(value.filter((item) => item !== entry))}
              >
                <XIcon className="size-3" />
              </button>
            </Badge>
          )
        })}
        <input
          id={id}
          value={draft}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          placeholder={value.length === 0 ? 'name@company.com' : undefined}
          aria-invalid={invalid}
          className="placeholder:text-muted-foreground min-w-40 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onBlur={() => commit(draft)}
        />
      </div>
      <FieldError errors={errors} />
    </Field>
  )
}
