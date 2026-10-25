import { useQueryClient } from '@tanstack/react-query'
import { useBlocker } from '@tanstack/react-router'
import { CircleAlertIcon, RefreshCwIcon, SaveIcon, UndoIcon } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  profileKeys,
  profileService,
  useProfile,
  useUpdateProfile,
  type TProfile,
} from '@/apis/profile'
import { useSettings } from '@/apis/settings'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { PlaceholderProblems } from '@/components/features/shared/placeholder-problems'
import { SenderAddressInput } from '@/components/features/shared/sender-address-input'
import { usePlaceholderTargets, VariableChips } from '@/components/features/shared/variable-chips'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { errorCode, errorFields, errorMessage } from '@/libs/axios'
import { toFieldErrors } from '@/libs/form'
import { HighlightsField } from './highlights-field'
import {
  MAX_APPLICANT_NAME,
  MAX_PORTFOLIO,
  MAX_SENDER_NAME,
  MAX_TEMPLATE_SUBJECT,
  profileDefaults,
  profileSchema,
  sameProfileContent,
  sameProfileValues,
  toFormFieldPaths,
  toProfileUpdate,
} from './profile-schema'
import { ResumeCard } from './resume-card'
import { useProfileForm, type TProfileFormApi } from './use-profile-form'

const NO_DOMAINS: string[] = []

function numberValue(value: number): number | string {
  return Number.isNaN(value) ? '' : value
}

function parseNumber(text: string): number {
  return text === '' ? Number.NaN : Number(text)
}

export function ProfileSettingsPage() {
  const profile = useProfile()
  const { data: settings } = useSettings()

  if (profile.isPending) {
    return (
      <>
        <Skeleton className={cn(PAGE_GUTTER, 'h-56')} />
        <Skeleton className={cn(PAGE_GUTTER, 'h-40')} />
        <Skeleton className={cn(PAGE_GUTTER, 'mb-6 h-72')} />
      </>
    )
  }
  if (profile.isError) {
    return (
      <Alert variant="destructive" className={cn(PAGE_GUTTER, 'mb-6 w-auto')}>
        <CircleAlertIcon />
        <AlertTitle>Could not load the outreach profile</AlertTitle>
        <AlertDescription>{errorMessage(profile.error)}</AlertDescription>
      </Alert>
    )
  }
  return (
    <ProfileEditor
      profile={profile.data}
      domains={settings?.sender_domains ?? NO_DOMAINS}
      dailyCap={settings?.quota?.daily_cap ?? null}
    />
  )
}

function ApplicantCard({ form }: { form: TProfileFormApi }) {
  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Applicant</CardTitle>
        <CardDescription>
          Who the outreach emails introduce. Replies go to this email address.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup className="grid gap-4 md:grid-cols-2">
          <form.Field name="applicant.name">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="profile-name">Name</FieldLabel>
                <Input
                  id="profile-name"
                  autoComplete="name"
                  maxLength={MAX_APPLICANT_NAME}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Field name="applicant.email">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="profile-email">Email</FieldLabel>
                <Input
                  id="profile-email"
                  type="email"
                  autoComplete="email"
                  className="font-mono"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Field name="applicant.portfolio">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0} className="md:col-span-2">
                <FieldLabel htmlFor="profile-portfolio">Portfolio (optional)</FieldLabel>
                <Input
                  id="profile-portfolio"
                  type="url"
                  maxLength={MAX_PORTFOLIO}
                  placeholder="https://yourname.dev"
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
        </FieldGroup>
      </CardContent>
    </Card>
  )
}

function SenderCard({ form, domains }: { form: TProfileFormApi; domains: string[] }) {
  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Sender</CardTitle>
        <CardDescription>The address outreach emails and hunts are sent from.</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup className="grid gap-4 md:grid-cols-2">
          <form.Field name="sender.address">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="profile-sender">Address</FieldLabel>
                <SenderAddressInput
                  id="profile-sender"
                  value={field.state.value}
                  domains={domains}
                  invalid={field.state.meta.errors.length > 0}
                  onChange={field.handleChange}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Field name="sender.name">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="profile-sender-name">Display name (optional)</FieldLabel>
                <Input
                  id="profile-sender-name"
                  maxLength={MAX_SENDER_NAME}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
        </FieldGroup>
      </CardContent>
    </Card>
  )
}

function HighlightsCard({ form }: { form: TProfileFormApi }) {
  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Highlights</CardTitle>
        <CardDescription>The achievements each email can mention.</CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup className="gap-5">
          <form.Field name="applicant.max_highlights">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="profile-max-highlights">Highlights per email</FieldLabel>
                <Input
                  id="profile-max-highlights"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={20}
                  className="w-full sm:w-32"
                  value={numberValue(field.state.value)}
                  onChange={(event) => field.handleChange(parseNumber(event.target.value))}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <HighlightsField form={form} />
        </FieldGroup>
      </CardContent>
    </Card>
  )
}

function TemplateCard({ form, variables }: { form: TProfileFormApi; variables: string[] }) {
  const targets = usePlaceholderTargets()

  const insertVariable = (name: string) =>
    targets.insert(
      name,
      {
        subject: form.getFieldValue('template.subject'),
        body: form.getFieldValue('template.body'),
      },
      (field, text) =>
        form.setFieldValue(field === 'subject' ? 'template.subject' : 'template.body', text),
    )

  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Outreach email</CardTitle>
        <CardDescription>
          The message Explore and Auto hunt start from. Placeholders are filled in for each startup.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup className="gap-5">
          <form.Field name="template.subject">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="profile-subject">Subject</FieldLabel>
                <Input
                  id="profile-subject"
                  ref={targets.subjectRef}
                  maxLength={MAX_TEMPLATE_SUBJECT}
                  value={field.state.value}
                  onFocus={targets.focusSubject}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <Field>
            <FieldLabel>Variables</FieldLabel>
            <VariableChips variables={variables} onInsert={insertVariable} />
          </Field>
          <form.Field name="template.body">
            {(field) => (
              <Field data-invalid={field.state.meta.errors.length > 0}>
                <FieldLabel htmlFor="profile-body">Message</FieldLabel>
                <Textarea
                  id="profile-body"
                  ref={targets.bodyRef}
                  rows={14}
                  className="min-h-64 font-mono text-xs leading-relaxed"
                  value={field.state.value}
                  onFocus={targets.focusBody}
                  onChange={(event) => field.handleChange(event.target.value)}
                  aria-invalid={field.state.meta.errors.length > 0}
                />
                <FieldError errors={toFieldErrors(field.state.meta.errors)} />
              </Field>
            )}
          </form.Field>
          <form.Subscribe
            selector={(state) =>
              [state.values.template.subject, state.values.template.body] as const
            }
          >
            {([subject, body]) => <PlaceholderProblems texts={[subject, body]} />}
          </form.Subscribe>
        </FieldGroup>
      </CardContent>
    </Card>
  )
}

function LimitsCard({ form, dailyCap }: { form: TProfileFormApi; dailyCap: number | null }) {
  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Limits</CardTitle>
        <CardDescription>How many outreach emails may go out per UTC day.</CardDescription>
      </CardHeader>
      <CardContent>
        <form.Field name="outreach.daily_limit">
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor="profile-daily-limit">Outreach emails per day</FieldLabel>
              <Input
                id="profile-daily-limit"
                type="number"
                inputMode="numeric"
                min={0}
                max={100}
                className="w-full sm:w-32"
                value={numberValue(field.state.value)}
                onChange={(event) => field.handleChange(parseNumber(event.target.value))}
                aria-invalid={field.state.meta.errors.length > 0}
              />
              <FieldDescription>
                From 0 to 100. These also count toward the global daily cap
                {dailyCap === null ? '' : ` of ${dailyCap}`}, so the lower of the two applies.
              </FieldDescription>
              <FieldError errors={toFieldErrors(field.state.meta.errors)} />
            </Field>
          )}
        </form.Field>
      </CardContent>
    </Card>
  )
}

type TProfileEditorProps = {
  profile: TProfile
  domains: string[]
  dailyCap: number | null
}

function ProfileEditor({ profile, domains, dailyCap }: TProfileEditorProps) {
  const queryClient = useQueryClient()
  const update = useUpdateProfile()
  const [base, setBase] = useState(profile)
  const [conflict, setConflict] = useState(false)
  const defaults = useMemo(() => profileDefaults(base), [base])
  const schema = useMemo(() => profileSchema(domains), [domains])
  const form = useProfileForm(defaults, schema)

  const unsaved = useCallback(
    () => !sameProfileValues(form.state.values, defaults),
    [form, defaults],
  )
  const shouldBlockFn = useCallback(
    ({ current, next }: { current: { pathname: string }; next: { pathname: string } }) =>
      current.pathname !== next.pathname && unsaved(),
    [unsaved],
  )
  const blocker = useBlocker({ shouldBlockFn, enableBeforeUnload: unsaved, withResolver: true })

  const save = async () => {
    await form.handleSubmit()
    if (!form.state.isSubmitSuccessful) {
      toast.error('Fix the highlighted fields first')
      return
    }
    if (!sameProfileContent(base, profile)) {
      setConflict(true)
      return
    }
    try {
      const saved = await update.mutateAsync(toProfileUpdate(form.state.values, profile.version))
      setBase(saved)
      form.reset(profileDefaults(saved))
      toast.success('Profile saved')
    } catch (error) {
      if (errorCode(error) === 'version_conflict') {
        setConflict(true)
        return
      }
      const fields = toFormFieldPaths(errorFields(error))
      if (Object.keys(fields).length > 0) {
        form.setErrorMap({ onSubmit: { fields } })
      }
      toast.error('Could not save the profile', { description: errorMessage(error) })
    }
  }

  const reload = async () => {
    try {
      const fresh = await queryClient.fetchQuery({
        queryKey: profileKeys.all,
        queryFn: () => profileService.get().then((res) => res.data),
        staleTime: 0,
      })
      setBase(fresh)
      form.reset(profileDefaults(fresh))
      setConflict(false)
    } catch (error) {
      toast.error('Could not reload the profile', { description: errorMessage(error) })
    }
  }

  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {conflict && (
        <Alert variant="destructive" className={cn(PAGE_GUTTER, 'w-auto')}>
          <RefreshCwIcon />
          <AlertTitle>The profile changed somewhere else</AlertTitle>
          <AlertDescription>
            Reload it to keep editing. Your unsaved edits here are discarded.
          </AlertDescription>
          <AlertAction>
            <Button type="button" size="xs" variant="outline" onClick={() => void reload()}>
              Reload
            </Button>
          </AlertAction>
        </Alert>
      )}
      <ApplicantCard form={form} />
      <SenderCard form={form} domains={domains} />
      <ResumeCard resume={profile.resume} />
      <HighlightsCard form={form} />
      <TemplateCard form={form} variables={profile.variables} />
      <LimitsCard form={form} dailyCap={dailyCap} />
      <div
        className={cn(
          PAGE_GUTTER,
          'bg-background/90 sticky bottom-0 z-20 mb-6 flex flex-wrap items-center justify-end gap-2 rounded-t-lg border-t py-3 backdrop-blur',
        )}
      >
        <form.Subscribe selector={(state) => state.values}>
          {(values) => {
            const dirty = !sameProfileValues(values, defaults)
            return (
              <>
                <FieldDescription className="mr-auto text-xs">
                  {dirty ? 'Unsaved changes' : 'All changes saved'}
                </FieldDescription>
                <Button
                  type="button"
                  variant="outline"
                  disabled={!dirty || update.isPending}
                  onClick={() => form.reset(defaults)}
                >
                  <UndoIcon />
                  Discard
                </Button>
                <Button type="submit" disabled={!dirty || update.isPending || conflict}>
                  {update.isPending ? <Spinner /> : <SaveIcon />}
                  Save profile
                </Button>
              </>
            )
          }}
        </form.Subscribe>
      </div>
      <ConfirmDialog
        open={blocker.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) {
            blocker.reset?.()
          }
        }}
        title="Leave without saving?"
        description="Your changes to the outreach profile are not saved yet."
        confirmLabel="Leave"
        destructive
        onConfirm={() => blocker.proceed?.()}
      />
    </form>
  )
}
