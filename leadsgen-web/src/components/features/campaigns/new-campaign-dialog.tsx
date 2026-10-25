import { useForm } from '@tanstack/react-form'
import { MegaphoneIcon } from 'lucide-react'
import { useMemo } from 'react'
import { toast } from 'sonner'
import { z } from 'zod'
import { useCreateCampaign, type TCampaign } from '@/apis/campaigns'
import { useIdentities, type TIdentity } from '@/apis/identities'
import { useCapability, useSettings } from '@/apis/settings'
import { useTemplates, type TTemplate, type TTemplateParams } from '@/apis/templates'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { errorFields, errorMessage } from '@/libs/axios'
import { fieldErrorsFor, toFieldErrors } from '@/libs/form'
import { campaignContentFields, MAX_CAMPAIGN_NAME } from './campaign-builder'
import { CampaignSenderField } from './campaign-sender-field'

const NO_TEMPLATE = 'none'
const NO_IDENTITIES: TIdentity[] = []
const NO_DOMAINS: string[] = []
const NO_TEMPLATES: TTemplate[] = []
const TEMPLATE_PARAMS: TTemplateParams = { sort: 'name', order: 'asc', page: 1, per_page: 100 }
const FORM_FIELDS = ['name', 'from_address', 'from_name'] as const

type TNewCampaignDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (campaign: TCampaign) => void
}

export function NewCampaignDialog({ open, onOpenChange, onCreated }: TNewCampaignDialogProps) {
  const identities = useIdentities()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New campaign</DialogTitle>
          <DialogDescription>
            Name it and choose the sender. You write the message and add recipients next.
          </DialogDescription>
        </DialogHeader>
        {open && identities.isPending && (
          <FieldGroup className="gap-4">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </FieldGroup>
        )}
        {open && !identities.isPending && (
          <NewCampaignForm
            identities={identities.data ?? NO_IDENTITIES}
            onCreated={(campaign) => {
              onOpenChange(false)
              onCreated(campaign)
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

type TNewCampaignFormProps = {
  identities: TIdentity[]
  onCreated: (campaign: TCampaign) => void
}

function NewCampaignForm({ identities, onCreated }: TNewCampaignFormProps) {
  const { data: settings } = useSettings()
  const templatesEnabled = useCapability('templates')
  const templates = useTemplates(TEMPLATE_PARAMS)
  const create = useCreateCampaign()
  const domains = settings?.sender_domains ?? NO_DOMAINS
  const options = templatesEnabled ? (templates.data?.data ?? NO_TEMPLATES) : NO_TEMPLATES
  const identity = identities.find((item) => item.is_default) ?? identities[0]
  const schema = useMemo(
    () =>
      campaignContentFields(domains)
        .pick({ name: true, from_address: true, from_name: true })
        .extend({ template_id: z.string() }),
    [domains],
  )

  const form = useForm({
    defaultValues: {
      name: '',
      from_address: identity?.address ?? '',
      from_name: identity?.display_name ?? '',
      template_id: NO_TEMPLATE,
    },
    validators: { onSubmit: schema },
    onSubmit: ({ value, formApi }) => {
      const template = options.find((item) => item.id === value.template_id)
      create.mutate(
        {
          name: value.name.trim(),
          from_address: value.from_address.trim().toLowerCase(),
          from_name: value.from_name.trim() || null,
          ...(template ? { subject_template: template.subject, body_template: template.body } : {}),
        },
        {
          onSuccess: (campaign) => {
            toast.success(`Created ${campaign.name}`)
            onCreated(campaign)
          },
          onError: (error) => {
            const fields = fieldErrorsFor(errorFields(error), FORM_FIELDS)
            if (Object.keys(fields).length > 0) {
              formApi.setErrorMap({ onSubmit: { fields } })
              return
            }
            toast.error('Could not create the campaign', { description: errorMessage(error) })
          },
        },
      )
    },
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
        <form.Field name="name">
          {(field) => (
            <Field data-invalid={field.state.meta.errors.length > 0}>
              <FieldLabel htmlFor="new-campaign-name">Name</FieldLabel>
              <Input
                id="new-campaign-name"
                autoFocus
                placeholder="October launch"
                maxLength={MAX_CAMPAIGN_NAME}
                value={field.state.value}
                onChange={(event) => field.handleChange(event.target.value)}
                aria-invalid={field.state.meta.errors.length > 0}
              />
              <FieldDescription>Only your team sees the name.</FieldDescription>
              <FieldError errors={toFieldErrors(field.state.meta.errors)} />
            </Field>
          )}
        </form.Field>
        <form.Field name="from_address">
          {(field) => (
            <form.Field name="from_name">
              {(nameField) => (
                <CampaignSenderField
                  id="new-campaign-from"
                  address={field.state.value}
                  name={nameField.state.value}
                  identities={identities}
                  domains={domains}
                  errors={toFieldErrors(field.state.meta.errors)}
                  onChange={(address, name) => {
                    field.handleChange(address)
                    nameField.handleChange(name)
                  }}
                />
              )}
            </form.Field>
          )}
        </form.Field>
        {options.length > 0 && (
          <form.Field name="template_id">
            {(field) => (
              <Field>
                <FieldLabel htmlFor="new-campaign-template">Start from a template</FieldLabel>
                <Select value={field.state.value} onValueChange={field.handleChange}>
                  <SelectTrigger id="new-campaign-template" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_TEMPLATE}>Blank message</SelectItem>
                    {options.map((template) => (
                      <SelectItem key={template.id} value={template.id}>
                        {template.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>
                  The campaign keeps its own copy, so later template edits do not change it.
                </FieldDescription>
              </Field>
            )}
          </form.Field>
        )}
      </FieldGroup>
      <DialogFooter className="mt-4">
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={create.isPending}>
          {create.isPending ? <Spinner /> : <MegaphoneIcon />}
          Create campaign
        </Button>
      </DialogFooter>
    </form>
  )
}
