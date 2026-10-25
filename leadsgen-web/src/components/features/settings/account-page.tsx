import { KeyRoundIcon } from 'lucide-react'
import { useState } from 'react'
import { useSettings } from '@/apis/settings'
import { ChangePasswordDialog } from '@/components/layout/change-password-dialog'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export function AccountPage() {
  const { data: settings } = useSettings()
  const [changingPassword, setChangingPassword] = useState(false)
  const user = settings?.user

  return (
    <Card className={cn(PAGE_GUTTER, 'mb-6')}>
      <CardHeader>
        <CardTitle>Account</CardTitle>
        <CardDescription>
          Accounts are created with the seed script, so the name and email cannot be changed here.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="account-name">Name</FieldLabel>
            <Input id="account-name" readOnly value={user?.name ?? ''} placeholder="Not set" />
          </Field>
          <Field>
            <FieldLabel htmlFor="account-email">Email</FieldLabel>
            <Input id="account-email" readOnly className="font-mono" value={user?.email ?? ''} />
          </Field>
        </FieldGroup>
      </CardContent>
      <CardFooter className="border-t">
        <Button onClick={() => setChangingPassword(true)}>
          <KeyRoundIcon />
          Change password
        </Button>
      </CardFooter>
      <ChangePasswordDialog open={changingPassword} onOpenChange={setChangingPassword} />
    </Card>
  )
}
