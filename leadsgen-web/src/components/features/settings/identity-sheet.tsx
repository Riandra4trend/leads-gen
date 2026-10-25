import { useForm } from '@tanstack/react-form'
import { SaveIcon } from 'lucide-react'
import { useMemo } from 'react'
import { toast } from 'sonner'
import { useCreateIdentity, useUpdateIdentity, type TIdentity } from '@/apis/identities'
import { SenderAddressInput } from '@/components/features/shared/sender-address-input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { errorCode, errorFields, errorMessage } from '@/libs/axios'
import { fieldErrorsFor, toFieldErrors } from '@/libs/form'
import {
  identityDefaults,
  identitySchema,
  MAX_DISPLAY_NAME,
  MAX_SIGNATURE,
  toIdentityInput,
} from './identity-schema'

const IDENTITY_FIELDS = ['address', 'display_name', 'signature', 'is_default'] as const

type TIdentitySheetProps = {
  selected: string | null
  identities: TIdentity[] | undefined
  domains: string[]
  onClose: () => void
}

export function IdentitySheet({ selected, identities, domains, onClose }: TIdentitySheetProps) {
  const creating = selected === 'new'
  const identity = creating ? null : (identities?.find((item) => item.id === selected) ?? null)
  const missing = selected !== null && !creating && identities !== undefined && identity === null

  return (
    <Sheet open={selected !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader className="border-b">
          <SheetTitle className="pr-8">
            {creating ? 'New identity' : (identity?.address ?? 'Identity')}
          </SheetTitle>
          <SheetDescription>
            A saved sender with its display name and signature. Compose picks the default one.
          </SheetDescription>
        </SheetHeader>
        {missing && (
          <FieldGroup className="p-4">
            <Alert variant="destructive">
              <AlertTitle>This identity no longer exists</AlertTitle>
              <AlertDescription>It may have been deleted in another tab.</AlertDescription>
            </Alert>
          </FieldGroup>
        )}
        {(creating || identity) && (
          <IdentityForm
            key={identity?.id ?? 'new'}
            identity={identity}
            domains={domains}
            first={(identities?.length ?? 0) === 0}
            onDone={onClose}
          />
        )}
      </SheetContent>
    </Sheet>
  )
}

type TIdentityFormProps = {
  identity: TIdentity | null
  domains: string[]
  first: boolean
  onDone: () => void
}

function IdentityForm({ identity, domains, first, onDone }: TIdentityFormProps) {
  const create = useCreateIdentity()
  const update = useUpdateIdentity()
  const schema = useMemo(() => identitySchema(domains, identity === null), [domains, identity])
  const pending = create.isPending || update.isPending

  const form = useForm({
    defaultValues: identityDefaults(identity, domains, first),
    validators: { onSubmit: schema },
    onSubmit: ({ value, formApi }) => {
      const input = toIdentityInput(value)
      const onError = (error: unknown) => {
        if (errorCode(error) === 'duplicate') {
          formApi.setErrorMap({
            onSubmit: { fields: { address: 'This address is already an identity' } },
          })
          return
        }
        const fields = fieldErrorsFor(errorFields(error), IDENTITY_FIELDS)
        if (Object.keys(fields).length > 0) {
          formApi.setErrorMap({ onSubmit: { fields } })
          return
        }
        toast.error('Could not save the identity', { description: errorMessage(error) })
      }
      if (identity) {
        update.mutate(
          {
            id: identity.id,
            display_name: input.display_name,
            signature: input.signature,
            is_default: input.is_default,
          },
          {
            onSuccess: (saved) => {
              toast.success(`Saved ${saved.address}`)
              onDone()
            },
            onError,
          },
        )
        return
      }
      create.mutate(input, {
        onSuccess: (saved) => {
          toast.success(`Added ${saved.address}`)
          onDone()
        },
        onError,
      })
    },
  })

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <ScrollArea className="min-h-0 flex-1">
        <FieldGroup className="gap-5 p-4">
          <form.Field name="address">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="identity-address">Address</FieldLabel>
                {identity ? (
                  <Input
                    id="identity-address"
                    readOnly
                    className="font-mono"
                    value={identity.address}
                  />
                ) : (
                  <SenderAddressInput
                    id="identity-address"
                    value={field.state.value}
                    domains={domains}
                    invalid={field.state.meta.errors.length > 0}
                    onChange={field.handleChange}
                  />
                )}
                <FieldDescription>
                  {identity
                    ? 'The address cannot change. Add a new identity for another address.'
                    : 'Replies to this address reach the Inbox once mail routing points to Leads Gen.'}
                </FieldDescription>
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Field name="display_name">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="identity-name">Display name</FieldLabel>
                <Input
                  id="identity-name"
                  maxLength={MAX_DISPLAY_NAME}
                  placeholder="Weaveward Sales"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Field name="signature">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="identity-signature">Signature</FieldLabel>
                <Textarea
                  id="identity-signature"
                  rows={5}
                  maxLength={MAX_SIGNATURE}
                  className="font-mono text-xs"
                  placeholder={'Weaveward Sales\nhttps://weaveward.com'}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldDescription>
                  Added to new messages written from this address.
                </FieldDescription>
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Field name="is_default">
            {(field) => (
              <Field orientation="horizontal" className="items-start">
                <Switch
                  id="identity-default"
                  checked={field.state.value}
                  disabled={identity?.is_default === true}
                  onCheckedChange={field.handleChange}
                />
                <FieldContent>
                  <FieldLabel htmlFor="identity-default">Default sender</FieldLabel>
                  <FieldDescription>
                    {identity?.is_default
                      ? 'Make another identity the default to change this.'
                      : 'Preselected in compose. Only one identity is the default.'}
                  </FieldDescription>
                </FieldContent>
              </Field>
            )}
          </form.Field>
        </FieldGroup>
      </ScrollArea>
      <SheetFooter className="flex-row items-center justify-end border-t">
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner /> : <SaveIcon />}
          {identity ? 'Save' : 'Add identity'}
        </Button>
      </SheetFooter>
    </form>
  )
}
