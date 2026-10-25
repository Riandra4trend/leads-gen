import { useCallback, useRef } from 'react'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'
import { insertPlaceholder, placeholderToken } from '@/libs/placeholders'

type TPlaceholderTarget = 'subject' | 'body'

type TVariableChipsProps = {
  variables: readonly string[]
  onInsert: (name: string) => void
  muted?: ReadonlySet<string>
  className?: string
}

export function VariableChips({ variables, onInsert, muted, className }: TVariableChipsProps) {
  return (
    <div
      role="group"
      aria-label="Insert a variable"
      className={cn('flex flex-wrap gap-1.5', className)}
    >
      {variables.map((name) => (
        <Badge
          key={name}
          asChild
          variant={muted?.has(name) ? 'secondary' : 'outline'}
          className="cursor-pointer font-mono"
        >
          <button
            type="button"
            title={`Insert ${placeholderToken(name)}`}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onInsert(name)}
          >
            {placeholderToken(name)}
          </button>
        </Badge>
      ))}
    </div>
  )
}

type TPlaceholderValues = Record<TPlaceholderTarget, string>

export function usePlaceholderTargets() {
  const subjectRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const target = useRef<TPlaceholderTarget>('body')

  const focusSubject = useCallback(() => {
    target.current = 'subject'
  }, [])

  const focusBody = useCallback(() => {
    target.current = 'body'
  }, [])

  const insert = useCallback(
    (
      name: string,
      values: TPlaceholderValues,
      apply: (field: TPlaceholderTarget, text: string) => void,
    ) => {
      const field = target.current
      const element = field === 'subject' ? subjectRef.current : bodyRef.current
      const text = values[field]
      const next = insertPlaceholder(
        text,
        element?.selectionStart ?? text.length,
        element?.selectionEnd ?? text.length,
        name,
      )
      apply(field, next.text)
      window.requestAnimationFrame(() => {
        element?.focus()
        element?.setSelectionRange(next.cursor, next.cursor)
      })
    },
    [],
  )

  return { subjectRef, bodyRef, focusSubject, focusBody, insert }
}
