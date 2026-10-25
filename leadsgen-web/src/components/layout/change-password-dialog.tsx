import { useForm } from '@tanstack/react-form'
import { KeyRoundIcon } from 'lucide-react'
import { toast } from 'sonner'
import { useChangePassword } from '@/apis/auth'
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
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { errorFields, errorMessage } from '@/libs/axios'
import { fieldErrorsFor, toFieldErrors } from '@/libs/form'
import { changePasswordSchema, type TChangePassword } from './change-password-schema'

const SERVER_FIELDS = ['current_password', 'new_password'] as const

type TPasswordFieldName = keyof TChangePassword

const PASSWORD_FIELDS: { name: TPasswordFieldName; label: string; autoComplete: string }[] = [
  { name: 'current_password', label: 'Current password', autoComplete: 'current-password' },
  { name: 'new_password', label: 'New password', autoComplete: 'new-password' },
  { name: 'confirm', label: 'Confirm new password', autoComplete: 'new-password' },
]

function signedOutMessage(revoked: number): string {
  if (revoked === 1) {
    return 'Password changed. 1 other session was signed out.'
  }
  return `Password changed. ${revoked} other sessions were signed out.`
}

type TChangePasswordDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ChangePasswordDialog({ open, onOpenChange }: TChangePasswordDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change password</DialogTitle>
          <DialogDescription>
            Other sessions are signed out. You stay signed in on this browser.
          </DialogDescription>
        </DialogHeader>
        {open && <ChangePasswordForm onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  )
}

function ChangePasswordForm({ onDone }: { onDone: () => void }) {
  const change = useChangePassword()

  const submit = (value: TChangePassword): void =>
    change.mutate(
      { current_password: value.current_password, new_password: value.new_password },
      {
        onSuccess: (result) => {
          toast.success(signedOutMessage(result.revoked_sessions))
          onDone()
        },
        onError: (error) => {
          const fields = fieldErrorsFor(errorFields(error), SERVER_FIELDS)
          if (Object.keys(fields).length > 0) {
            form.setErrorMap({ onSubmit: { fields } })
            return
          }
          toast.error('Could not change the password', { description: errorMessage(error) })
        },
      },
    )

  const form = useForm({
    defaultValues: { current_password: '', new_password: '', confirm: '' },
    validators: { onSubmit: changePasswordSchema },
    onSubmit: ({ value }) => submit(value),
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void form.handleSubmit()
      }}
    >
      <FieldGroup className="gap-4">
        {PASSWORD_FIELDS.map(({ name, label, autoComplete }) => (
          <form.Field key={name} name={name}>
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor={`password-${name}`}>{label}</FieldLabel>
                <Input
                  id={`password-${name}`}
                  type="password"
                  autoComplete={autoComplete}
                  maxLength={1024}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
        ))}
      </FieldGroup>
      <DialogFooter className="mt-4">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <form.Subscribe selector={(state) => state.canSubmit}>
          {(canSubmit) => (
            <Button type="submit" disabled={!canSubmit || change.isPending}>
              {change.isPending ? <Spinner /> : <KeyRoundIcon />}
              Change password
            </Button>
          )}
        </form.Subscribe>
      </DialogFooter>
    </form>
  )
}
