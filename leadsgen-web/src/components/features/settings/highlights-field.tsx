import { ArrowDownIcon, ArrowUpIcon, PinIcon, PlusIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useState, type KeyboardEvent } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field'
import { Item, ItemGroup } from '@/components/ui/item'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { toFieldErrors, type TFieldErrorItem } from '@/libs/form'
import {
  MAX_HIGHLIGHT_TEXT,
  MAX_HIGHLIGHTS,
  MAX_KEYWORD_LENGTH,
  MAX_KEYWORDS,
  NEW_HIGHLIGHT,
} from './profile-schema'
import type { TProfileFormApi } from './use-profile-form'

const COMMIT_KEYS = new Set(['Enter', ','])

type TKeywordsInputProps = {
  id: string
  value: string[]
  onChange: (value: string[]) => void
  errors: TFieldErrorItem[]
}

export function addKeywords(current: string[], text: string): string[] {
  const seen = new Set(current.map((keyword) => keyword.toLowerCase()))
  const next = [...current]
  for (const part of text.split(',')) {
    const keyword = part.trim().slice(0, MAX_KEYWORD_LENGTH)
    if (keyword !== '' && !seen.has(keyword.toLowerCase()) && next.length < MAX_KEYWORDS) {
      seen.add(keyword.toLowerCase())
      next.push(keyword)
    }
  }
  return next
}

function KeywordsInput({ id, value, onChange, errors }: TKeywordsInputProps) {
  const [draft, setDraft] = useState('')
  const invalid = errors.length > 0
  const full = value.length >= MAX_KEYWORDS

  const commit = () => {
    if (draft.trim() !== '') {
      onChange(addKeywords(value, draft))
    }
    setDraft('')
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (COMMIT_KEYS.has(event.key)) {
      event.preventDefault()
      commit()
      return
    }
    if (event.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1))
    }
  }

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id} className="text-muted-foreground text-xs font-normal">
        Keywords that make it relevant ({value.length}/{MAX_KEYWORDS})
      </FieldLabel>
      <div
        className={cn(
          'border-input dark:bg-input/30 focus-within:border-ring focus-within:ring-ring/50 flex min-h-8 w-full flex-wrap items-center gap-1 rounded-lg border px-1.5 py-1 transition-colors focus-within:ring-3',
          invalid && 'border-destructive ring-destructive/20 dark:ring-destructive/40',
        )}
      >
        {value.map((keyword) => (
          <Badge key={keyword} variant="secondary" className="h-6 gap-1 pr-0.5">
            {keyword}
            <button
              type="button"
              className="hover:bg-muted rounded-sm p-0.5"
              aria-label={`Remove keyword ${keyword}`}
              onClick={() => onChange(value.filter((item) => item !== keyword))}
            >
              <XIcon className="size-3" />
            </button>
          </Badge>
        ))}
        <input
          id={id}
          value={draft}
          disabled={full}
          autoComplete="off"
          placeholder={value.length === 0 ? 'legal, compliance, documents' : undefined}
          className="placeholder:text-muted-foreground min-w-32 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          onBlur={commit}
        />
      </div>
      <FieldError errors={errors} />
    </Field>
  )
}

export function HighlightsField({ form }: { form: TProfileFormApi }) {
  return (
    <form.Field name="applicant.highlights" mode="array">
      {(field) => (
        <FieldSet>
          <FieldLegend variant="label">Highlights ({field.state.value.length})</FieldLegend>
          <FieldDescription>
            Short proof points for the {'{{highlights}}'} list. Pinned ones always come first; the
            others are picked by how well their keywords match each startup.
          </FieldDescription>
          {field.state.value.length > 0 && (
            <ItemGroup className="gap-3">
              {field.state.value.map((highlight, index) => (
                <Item key={index} variant="outline" className="flex-col items-stretch gap-3">
                  <form.Field name={`applicant.highlights[${index}].text`}>
                    {(textField) => (
                      <Field data-invalid={textField.state.meta.errors.length > 0}>
                        <FieldLabel htmlFor={`highlight-${index}-text`} className="gap-2">
                          Highlight {index + 1}
                          {highlight.pinned && (
                            <Badge variant="outline" className="text-primary">
                              <PinIcon />
                              Pinned
                            </Badge>
                          )}
                        </FieldLabel>
                        <Textarea
                          id={`highlight-${index}-text`}
                          rows={2}
                          maxLength={MAX_HIGHLIGHT_TEXT}
                          placeholder="Built a scraper that processes 2M pages a day"
                          value={textField.state.value}
                          onChange={(event) => textField.handleChange(event.target.value)}
                          aria-invalid={textField.state.meta.errors.length > 0}
                        />
                        <FieldError errors={toFieldErrors(textField.state.meta.errors)} />
                      </Field>
                    )}
                  </form.Field>
                  <form.Field name={`applicant.highlights[${index}].keywords`}>
                    {(keywordsField) => (
                      <KeywordsInput
                        id={`highlight-${index}-keywords`}
                        value={keywordsField.state.value}
                        onChange={keywordsField.handleChange}
                        errors={toFieldErrors(keywordsField.state.meta.errors)}
                      />
                    )}
                  </form.Field>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <form.Field name={`applicant.highlights[${index}].pinned`}>
                      {(pinnedField) => (
                        <Field orientation="horizontal" className="w-auto">
                          <Switch
                            id={`highlight-${index}-pinned`}
                            checked={pinnedField.state.value}
                            onCheckedChange={pinnedField.handleChange}
                          />
                          <FieldLabel htmlFor={`highlight-${index}-pinned`} className="font-normal">
                            Always include
                          </FieldLabel>
                        </Field>
                      )}
                    </form.Field>
                    <ButtonGroup aria-label={`Arrange highlight ${index + 1}`}>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label="Move up"
                        disabled={index === 0}
                        onClick={() => field.moveValue(index, index - 1)}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label="Move down"
                        disabled={index === field.state.value.length - 1}
                        onClick={() => field.moveValue(index, index + 1)}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-sm"
                        aria-label={`Remove highlight ${index + 1}`}
                        onClick={() => field.removeValue(index)}
                      >
                        <Trash2Icon />
                      </Button>
                    </ButtonGroup>
                  </div>
                </Item>
              ))}
            </ItemGroup>
          )}
          <Button
            type="button"
            variant="outline"
            className="w-fit"
            disabled={field.state.value.length >= MAX_HIGHLIGHTS}
            onClick={() => field.pushValue({ ...NEW_HIGHLIGHT, keywords: [] })}
          >
            <PlusIcon />
            Add highlight
          </Button>
          <FieldError errors={toFieldErrors(field.state.meta.errors)} />
        </FieldSet>
      )}
    </form.Field>
  )
}
