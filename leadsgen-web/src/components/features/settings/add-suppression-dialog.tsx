import { useForm } from '@tanstack/react-form'
import { ShieldBanIcon } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { useAddSuppression } from '@/apis/suppressions'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { errorCode, errorFields, errorMessage } from '@/libs/axios'
import { isEmailAddress } from '@/libs/email-address'
import { fieldErrorsFor, toFieldErrors } from '@/libs/form'

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const MAX_DETAIL = 500

export function isSuppressibleAddress(value: string): boolean {
  const address = value.trim().toLowerCase()
  if (address.length < 3 || address.length > 254) {
    return false
  }
  return address.startsWith('@') ? HOSTNAME.test(address.slice(1)) : isEmailAddress(address)
}

const suppressionSchema = z.object({
  address: z
    .string()
    .refine(isSuppressibleAddress, 'Enter an email address, or @domain for a whole domain'),
  detail: z.string().max(MAX_DETAIL, `Use at most ${MAX_DETAIL} characters`),
})

type TAddSuppressionDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function AddSuppressionDialog({ open, onOpenChange }: TAddSuppressionDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a suppression</DialogTitle>
          <DialogDescription>
            Leads Gen never emails a suppressed address again, from compose, campaigns or outreach.
          </DialogDescription>
        </DialogHeader>
        {open && <AddSuppressionForm onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function AddSuppressionForm({ onDone }: { onDone: () => void }) {
  const add = useAddSuppression()
  const form = useForm({
    defaultValues: { address: '', detail: '' },
    validators: { onSubmit: suppressionSchema },
    onSubmit: ({ value, formApi }) =>
      add.mutate(
        { address: value.address.trim().toLowerCase(), detail: value.detail.trim() || null },
        {
          onSuccess: (suppression) => {
            toast(`${suppression.address} is suppressed`)
            onDone()
          },
          onError: (error) => {
            if (errorCode(error) === 'duplicate') {
              formApi.setErrorMap({
                onSubmit: { fields: { address: 'This address is already suppressed' } },
              })
              return
            }
            const fields = fieldErrorsFor(errorFields(error), ['address', 'detail'] as const)
            if (Object.keys(fields).length > 0) {
              formApi.setErrorMap({ onSubmit: { fields } })
              return
            }
            toast.error('Could not add the suppression', { description: errorMessage(error) })
          },
        },
      ),
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        event.stopPropagation()
        void form.handleSubmit()
      }}
    >
      <FieldGroup className="gap-4">
        <form.Field name="address">
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor="suppression-address">Address or domain</FieldLabel>
              <Input
                id="suppression-address"
                autoFocus
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                placeholder="jane@acme.ai or @acme.ai"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-invalid={field.state.meta.errors.length > 0}
              />
              <FieldError errors={toFieldErrors(field.state.meta.errors)} />
            </Field>
          )}
        </form.Field>
        <form.Field name="detail">
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor="suppression-detail">Note (optional)</FieldLabel>
              <Input
                id="suppression-detail"
                maxLength={MAX_DETAIL}
                placeholder="Asked not to be contacted"
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-invalid={field.state.meta.errors.length > 0}
              />
              <FieldDescription>Your team sees this in the list.</FieldDescription>
              <FieldError errors={toFieldErrors(field.state.meta.errors)} />
            </Field>
          )}
        </form.Field>
      </FieldGroup>
      <DialogFooter className="mt-4">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={add.isPending}>
          {add.isPending ? <Spinner /> : <ShieldBanIcon />}
          Suppress
        </Button>
      </DialogFooter>
    </form>
  )
}
