import { Field } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

type TSenderAddressInputProps = {
  id: string
  value: string
  onChange: (address: string) => void
  domains: readonly string[]
  invalid?: boolean
  disabled?: boolean
}

export function splitSenderAddress(address: string, fallbackDomain: string) {
  const at = address.lastIndexOf('@')
  if (at === -1) {
    return { local: address, domain: fallbackDomain }
  }
  return { local: address.slice(0, at), domain: address.slice(at + 1) || fallbackDomain }
}

export function SenderAddressInput({
  id,
  value,
  onChange,
  domains,
  invalid,
  disabled,
}: TSenderAddressInputProps) {
  const parts = splitSenderAddress(value, domains[0] ?? '')
  const options =
    parts.domain && !domains.includes(parts.domain) ? [...domains, parts.domain] : domains
  const setAddress = (local: string, domain: string) =>
    onChange(`${local.trim().toLowerCase()}@${domain}`)

  return (
    <Field orientation="responsive" className="gap-2">
      <InputGroup className="sm:flex-1">
        <InputGroupInput
          id={id}
          aria-label="Address before the @"
          placeholder="name"
          className="font-mono"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={parts.local}
          onChange={(event) => setAddress(event.target.value, parts.domain)}
          aria-invalid={invalid}
        />
        <InputGroupAddon align="inline-end">@</InputGroupAddon>
      </InputGroup>
      <Select
        value={parts.domain}
        disabled={disabled}
        onValueChange={(domain) => setAddress(parts.local, domain)}
      >
        <SelectTrigger aria-label="Sender domain" className="w-full sm:w-48" aria-invalid={invalid}>
          <SelectValue placeholder="Domain" />
        </SelectTrigger>
        <SelectContent>
          {options.map((domain) => (
            <SelectItem key={domain} value={domain}>
              {domain}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  )
}
