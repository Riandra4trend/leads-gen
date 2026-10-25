import { useForm } from '@tanstack/react-form'
import type { TAttachmentMeta } from '@/apis/attachments'
import type { TIdentity } from '@/apis/identities'
import type { TDraftInput, TMessage } from '@/apis/messages'
import type { composeSchema } from './compose-schema'

export type TComposeValues = {
  from_address: string
  from_name: string
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  body_text: string
  attachments: TAttachmentMeta[]
}

export function signatureBlock(identity: TIdentity | undefined): string {
  return identity?.signature ? `\n\n${identity.signature}` : ''
}

export function isBodyEmpty(body: string, identities: TIdentity[]): boolean {
  return (
    body.trim() === '' ||
    identities.some((identity) => identity.signature && body === signatureBlock(identity))
  )
}

export function composeDefaults(draft: TMessage | null, identities: TIdentity[]): TComposeValues {
  if (draft) {
    return {
      from_address: draft.from_address,
      from_name: draft.from_name ?? '',
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      body_text: draft.body_text,
      attachments: draft.attachments,
    }
  }
  const identity = identities.find((item) => item.is_default) ?? identities[0]
  return {
    from_address: identity?.address ?? '',
    from_name: identity?.display_name ?? '',
    to: [],
    cc: [],
    bcc: [],
    subject: '',
    body_text: signatureBlock(identity),
    attachments: [],
  }
}

export function toDraftInput(values: TComposeValues): TDraftInput {
  return {
    from_address: values.from_address,
    from_name: values.from_name.trim() || null,
    to: values.to,
    cc: values.cc,
    bcc: values.bcc,
    subject: values.subject,
    body_text: values.body_text,
    attachment_ids: values.attachments.map((attachment) => attachment.id),
  }
}

export function useComposeForm(
  defaultValues: TComposeValues,
  schema: ReturnType<typeof composeSchema>,
) {
  return useForm({
    defaultValues,
    validators: { onSubmit: schema },
  })
}

export type TComposeFormApi = ReturnType<typeof useComposeForm>
