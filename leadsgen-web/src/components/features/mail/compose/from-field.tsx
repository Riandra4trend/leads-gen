import { useState } from 'react'
import type { TIdentity } from '@/apis/identities'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { toFieldErrors } from '@/libs/form'
import { isBodyEmpty, signatureBlock, type TComposeFormApi } from './use-compose-form'

const OTHER_ADDRESS = 'other'

type TFromFieldProps = {
  form: TComposeFormApi
  identities: TIdentity[]
  domains: string[]
}

function identityLabel(identity: TIdentity): string {
  return identity.display_name ? `${identity.display_name} <${identity.address}>` : identity.address
}

function splitAddress(address: string, fallbackDomain: string) {
  const at = address.lastIndexOf('@')
  if (at === -1) {
    return { local: address, domain: fallbackDomain }
  }
  return { local: address.slice(0, at), domain: address.slice(at + 1) || fallbackDomain }
}

export function FromField({ form, identities, domains }: TFromFieldProps) {
  const [otherAddress, setOtherAddress] = useState(() => {
    const address = form.getFieldValue('from_address')
    const known = identities.some((identity) => identity.address === address)
    return !known && (address !== '' || identities.length === 0)
  })
  const fallbackDomain = domains[0] ?? ''

  const chooseIdentity = (identity: TIdentity) => {
    const previous = identities.find((item) => item.address === form.getFieldValue('from_address'))
    const body = form.getFieldValue('body_text')
    form.setFieldValue('from_address', identity.address)
    form.setFieldValue('from_name', identity.display_name ?? '')
    if (isBodyEmpty(body, identities) || body === signatureBlock(previous)) {
      form.setFieldValue('body_text', signatureBlock(identity))
    }
    setOtherAddress(false)
  }

  const chooseOtherAddress = () => {
    if (!otherAddress) {
      const { domain } = splitAddress(form.getFieldValue('from_address'), fallbackDomain)
      form.setFieldValue('from_address', `@${domain}`)
      form.setFieldValue('from_name', '')
    }
    setOtherAddress(true)
  }

  return (
    <form.Field name="from_address">
      {(field) => {
        const invalid = field.state.meta.errors.length > 0
        const selected = identities.find((identity) => identity.address === field.state.value)
        const parts = splitAddress(field.state.value, fallbackDomain)
        const setAddress = (local: string, domain: string) =>
          field.handleChange(`${local.trim().toLowerCase()}@${domain}`)

        return (
          <Field data-invalid={invalid}>
            <FieldLabel htmlFor="compose-from">From</FieldLabel>
            <Select
              value={otherAddress ? OTHER_ADDRESS : (selected?.id ?? '')}
              onValueChange={(value) => {
                if (value === OTHER_ADDRESS) {
                  chooseOtherAddress()
                  return
                }
                const identity = identities.find((item) => item.id === value)
                if (identity) {
                  chooseIdentity(identity)
                }
              }}
            >
              <SelectTrigger id="compose-from" className="w-full" aria-invalid={invalid}>
                <SelectValue placeholder="Choose a sender" />
              </SelectTrigger>
              <SelectContent>
                {identities.map((identity) => (
                  <SelectItem key={identity.id} value={identity.id}>
                    {identityLabel(identity)}
                  </SelectItem>
                ))}
                {identities.length > 0 && <SelectSeparator />}
                <SelectItem value={OTHER_ADDRESS}>Other address</SelectItem>
              </SelectContent>
            </Select>
            {otherAddress && (
              <Field orientation="responsive" className="gap-2">
                <InputGroup className="sm:flex-1">
                  <InputGroupInput
                    aria-label="Sender name before the @"
                    placeholder="name"
                    className="font-mono"
                    value={parts.local}
                    onChange={(event) => setAddress(event.target.value, parts.domain)}
                    aria-invalid={invalid}
                  />
                  <InputGroupAddon align="inline-end">@</InputGroupAddon>
                </InputGroup>
                <Select
                  value={parts.domain}
                  onValueChange={(domain) => setAddress(parts.local, domain)}
                >
                  <SelectTrigger aria-label="Sender domain" className="w-full sm:w-48">
                    <SelectValue placeholder="Domain" />
                  </SelectTrigger>
                  <SelectContent>
                    {domains.map((domain) => (
                      <SelectItem key={domain} value={domain}>
                        {domain}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            {otherAddress && (
              <form.Field name="from_name">
                {(nameField) => (
                  <Input
                    aria-label="Sender display name"
                    placeholder="Display name (optional)"
                    maxLength={100}
                    value={nameField.state.value}
                    onChange={(event) => nameField.handleChange(event.target.value)}
                  />
                )}
              </form.Field>
            )}
            <FieldError errors={toFieldErrors(field.state.meta.errors)} />
          </Field>
        )
      }}
    </form.Field>
  )
}
