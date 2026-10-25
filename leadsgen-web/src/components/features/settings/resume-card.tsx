import { DownloadIcon, FileTextIcon, Trash2Icon, UploadIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useDownloadResume, useRemoveResume, useUploadResume, type TResume } from '@/apis/profile'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { EmptyState } from '@/components/features/shared/empty-state'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { errorMessage } from '@/libs/axios'
import { formatBytes, formatDateTime, formatRelative } from '@/libs/datetime'
import { resumeProblem } from './profile-schema'

export function ResumeCard({ resume }: { resume: TResume | null }) {
  const upload = useUploadResume()
  const remove = useRemoveResume()
  const download = useDownloadResume()
  const inputRef = useRef<HTMLInputElement>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const busy = upload.isPending || remove.isPending

  const pick = (file: File | undefined) => {
    if (!file) {
      return
    }
    const problem = resumeProblem(file)
    if (problem) {
      toast.error(`Could not upload ${file.name}`, { description: problem })
      return
    }
    upload.mutate(file, {
      onSuccess: () => toast.success(resume ? 'Resume replaced' : 'Resume uploaded'),
      onError: (error) =>
        toast.error('Could not upload the resume', { description: errorMessage(error) }),
    })
  }

  const chooseFile = () => inputRef.current?.click()

  return (
    <Card className={PAGE_GUTTER}>
      <CardHeader>
        <CardTitle>Resume</CardTitle>
        <CardDescription>
          Attached to every outreach email. Compose and campaigns can attach it too.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {resume ? (
          <Item variant="outline">
            <ItemMedia variant="icon">
              <FileTextIcon />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="max-w-full truncate">{resume.filename}</ItemTitle>
              <ItemDescription title={formatDateTime(resume.uploaded_at)}>
                {formatBytes(resume.size_bytes)}, uploaded {formatRelative(resume.uploaded_at)}
              </ItemDescription>
            </ItemContent>
            <ItemActions className="flex-wrap">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={download.isPending}
                onClick={() =>
                  download.mutate(resume, {
                    onError: (error) =>
                      toast.error('Could not download the resume', {
                        description: errorMessage(error),
                      }),
                  })
                }
              >
                {download.isPending ? <Spinner /> : <DownloadIcon />}
                Download
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={chooseFile}
              >
                {upload.isPending ? <Spinner /> : <UploadIcon />}
                Replace
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
              >
                <Trash2Icon />
                Remove
              </Button>
            </ItemActions>
          </Item>
        ) : (
          <EmptyState
            icon={FileTextIcon}
            title="No resume yet"
            description="Upload a PDF, Word or text file of up to 5 MB. Outreach cannot send without one."
            action={
              <Button type="button" disabled={busy} onClick={chooseFile}>
                {upload.isPending ? <Spinner /> : <UploadIcon />}
                Upload resume
              </Button>
            }
          />
        )}
        <input
          ref={inputRef}
          type="file"
          hidden
          aria-label="Resume file"
          accept=".pdf,.doc,.docx,.txt"
          onChange={(event) => {
            pick(event.target.files?.[0])
            event.target.value = ''
          }}
        />
      </CardContent>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title="Remove the resume?"
        description="Outreach emails cannot be sent until you upload another one. Messages already sent keep their copy."
        confirmLabel="Remove"
        destructive
        onConfirm={() => {
          setConfirmRemove(false)
          remove.mutate(undefined, {
            onSuccess: () => toast('Resume removed'),
            onError: (error) =>
              toast.error('Could not remove the resume', { description: errorMessage(error) }),
          })
        }}
      />
    </Card>
  )
}
