import { AttachmentPicker } from '@/components/features/shared/attachment-picker'
import type { TAttachmentLimits } from '@/libs/files'
import { toFieldErrors } from '@/libs/form'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, MAX_TOTAL_ATTACHMENT_BYTES } from './compose-schema'
import type { TComposeFormApi } from './use-compose-form'

const COMPOSE_LIMITS: TAttachmentLimits = {
  maxFiles: MAX_ATTACHMENTS,
  maxFileBytes: MAX_ATTACHMENT_BYTES,
  maxTotalBytes: MAX_TOTAL_ATTACHMENT_BYTES,
}

export function AttachmentsField({ form }: { form: TComposeFormApi }) {
  return (
    <form.Field name="attachments">
      {(field) => (
        <AttachmentPicker
          id="compose-attachments"
          value={field.state.value}
          onAdd={(attachment) =>
            form.setFieldValue('attachments', (current) => [...current, attachment])
          }
          onRemove={(id) =>
            form.setFieldValue('attachments', (current) => current.filter((file) => file.id !== id))
          }
          limits={COMPOSE_LIMITS}
          hint="Or drop files here. Up to 5 files, 5 MB each and 10 MB in total."
          errors={toFieldErrors(field.state.meta.errors)}
        />
      )}
    </form.Field>
  )
}
