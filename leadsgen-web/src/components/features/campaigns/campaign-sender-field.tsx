import { useState } from 'react'
import type { TIdentity } from '@/apis/identities'
import {
  SenderAddressInput,
  splitSenderAddress,
} from '@/components/features/shared/sender-address-input'
import { Field, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { TFieldErrorItem } from '@/libs/form'
import { MAX_FROM_NAME } from './campaign-builder'

const OTHER_ADDRESS = 'other'

type TCampaignSenderFieldProps = {
  id: string
  address: string
  name: string
  identities: TIdentity[]
  domains: string[]
  errors: TFieldErrorItem[]
  onChange: (address: string, name: string) => void
}

function identityLabel(identity: TIdentity): string {
  return identity.display_name ? `${identity.display_name} <${identity.address}>` : identity.address
}

export function CampaignSenderField({
  id,
  address,
  name,
  identities,
  domains,
  errors,
  onChange,
}: TCampaignSenderFieldProps) {
  const [otherAddress, setOtherAddress] = useState(() => {
    const known = identities.some((identity) => identity.address === address)
    return !known && (address !== '' || identities.length === 0)
  })
  const invalid = errors.length > 0
  const selected = identities.find((identity) => identity.address === address)

  const choose = (value: string) => {
    if (value === OTHER_ADDRESS) {
      if (!otherAddress) {
        onChange(`@${splitSenderAddress(address, domains[0] ?? '').domain}`, '')
      }
      setOtherAddress(true)
      return
    }
    const identity = identities.find((item) => item.id === value)
    if (identity) {
      onChange(identity.address, identity.display_name ?? '')
      setOtherAddress(false)
    }
  }

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>From</FieldLabel>
      <Select value={otherAddress ? OTHER_ADDRESS : (selected?.id ?? '')} onValueChange={choose}>
        <SelectTrigger id={id} className="w-full" aria-invalid={invalid}>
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
        <SenderAddressInput
          id={`${id}-local`}
          value={address}
          domains={domains}
          invalid={invalid}
          onChange={(next) => onChange(next, name)}
        />
      )}
      {otherAddress && (
        <Input
          aria-label="Sender display name"
          placeholder="Display name (optional)"
          maxLength={MAX_FROM_NAME}
          value={name}
          onChange={(event) => onChange(address, event.target.value)}
        />
      )}
      <FieldError errors={errors} />
    </Field>
  )
}
