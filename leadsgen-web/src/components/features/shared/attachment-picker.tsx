import { PaperclipIcon, XIcon } from 'lucide-react'
import { useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import { useUploadAttachment, type TAttachmentMeta } from '@/apis/attachments'
import { useProfile, type TResume } from '@/apis/profile'
import { useCapability } from '@/apis/settings'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { formatBytes } from '@/libs/datetime'
import { attachmentProblem, type TAttachmentLimits } from '@/libs/files'
import type { TFieldErrorItem } from '@/libs/form'

type TUpload = { key: string; name: string; size: number }

type TAttachmentPickerProps = {
  id: string
  value: TAttachmentMeta[]
  onAdd: (attachment: TAttachmentMeta) => void
  onRemove: (id: string) => void
  limits: TAttachmentLimits
  hint: string
  errors: TFieldErrorItem[]
}

export function resumeAttachment(resume: TResume): TAttachmentMeta {
  return {
    id: resume.id,
    filename: resume.filename,
    content_type: resume.content_type,
    size_bytes: resume.size_bytes,
  }
}

export function AttachmentPicker({
  id,
  value,
  onAdd,
  onRemove,
  limits,
  hint,
  errors,
}: TAttachmentPickerProps) {
  const upload = useUploadAttachment()
  const profileEnabled = useCapability('profile')
  const profile = useProfile()
  const resume = profile.data?.resume ?? null
  const inputRef = useRef<HTMLInputElement>(null)
  const [uploads, setUploads] = useState<TUpload[]>([])
  const [dragging, setDragging] = useState(false)
  const resumeAttached = resume !== null && value.some((file) => file.id === resume.id)

  const addFiles = (files: File[]) => {
    let count = value.length + uploads.length
    let total =
      value.reduce((sum, file) => sum + file.size_bytes, 0) +
      uploads.reduce((sum, item) => sum + item.size, 0)
    for (const file of files) {
      const problem = attachmentProblem(file, count, total, limits)
      if (problem) {
        toast.error(`Could not attach ${file.name}`, { description: problem })
        continue
      }
      count += 1
      total += file.size
      const key = crypto.randomUUID()
      setUploads((current) => [...current, { key, name: file.name, size: file.size }])
      upload
        .mutateAsync(file)
        .then(onAdd)
        .catch((error: unknown) =>
          toast.error(`Could not attach ${file.name}`, { description: errorMessage(error) }),
        )
        .finally(() => setUploads((current) => current.filter((item) => item.key !== key)))
    }
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    addFiles(Array.from(event.dataTransfer.files))
  }

  const toggleResume = (checked: boolean) => {
    if (!resume) {
      return
    }
    if (!checked) {
      onRemove(resume.id)
      return
    }
    const total = value.reduce((sum, file) => sum + file.size_bytes, 0)
    const problem = attachmentProblem(
      { name: resume.filename, size: resume.size_bytes },
      value.length + uploads.length,
      total,
      { ...limits, maxFileBytes: Number.POSITIVE_INFINITY },
    )
    if (problem) {
      toast.error('Could not attach the resume', { description: problem })
      return
    }
    onAdd(resumeAttachment(resume))
  }

  return (
    <Field data-invalid={errors.length > 0}>
      <FieldLabel htmlFor={id}>Attachments</FieldLabel>
      <div
        className={cn(
          'flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-3 transition-colors',
          dragging && 'border-primary bg-primary/5',
        )}
        onDragOver={(event) => {
          event.preventDefault()
          setDragging(true)
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <Button type="button" variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
          <PaperclipIcon />
          Attach files
        </Button>
        <FieldDescription className="text-xs">{hint}</FieldDescription>
        <input
          id={id}
          ref={inputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(Array.from(event.target.files ?? []))
            event.target.value = ''
          }}
        />
      </div>
      {(value.length > 0 || uploads.length > 0) && (
        <ItemGroup className="gap-1">
          {value.map((file) => (
            <Item key={file.id} variant="outline" size="xs">
              <ItemMedia variant="icon">
                <PaperclipIcon />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="truncate">{file.filename}</ItemTitle>
              </ItemContent>
              <ItemDescription className="tabular-nums">
                {formatBytes(file.size_bytes)}
              </ItemDescription>
              <ItemActions>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${file.filename}`}
                  onClick={() => onRemove(file.id)}
                >
                  <XIcon />
                </Button>
              </ItemActions>
            </Item>
          ))}
          {uploads.map((item) => (
            <Item key={item.key} variant="outline" size="xs">
              <ItemMedia>
                <Spinner />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="truncate">{item.name}</ItemTitle>
              </ItemContent>
              <ItemDescription>Uploading</ItemDescription>
            </Item>
          ))}
        </ItemGroup>
      )}
      {profileEnabled && resume && (
        <Field orientation="horizontal">
          <Switch id={`${id}-resume`} checked={resumeAttached} onCheckedChange={toggleResume} />
          <FieldLabel htmlFor={`${id}-resume`} className="font-normal">
            Attach resume ({resume.filename})
          </FieldLabel>
        </Field>
      )}
      <FieldError errors={errors} />
    </Field>
  )
}
