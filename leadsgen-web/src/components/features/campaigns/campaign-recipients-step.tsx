import {
  ArrowRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClipboardPasteIcon,
  FileSpreadsheetIcon,
  Trash2Icon,
  UploadIcon,
} from 'lucide-react'
import { useDeferredValue, useMemo, useRef, useState, type DragEvent } from 'react'
import { toast } from 'sonner'
import {
  useClearRecipients,
  useUploadRecipients,
  type TCampaign,
  type TRecipientUploadMode,
} from '@/apis/campaigns'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { PAGE_GUTTER } from '@/components/layout/page-gutter'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { formatBytes } from '@/libs/datetime'
import { CampaignRecipientsTable } from './campaign-recipients-table'
import { customVariablesIn, missingCounts } from './campaign-variables'
import type { TCampaignSearch } from './campaigns-search'
import {
  chunkRecipients,
  importCsv,
  importPasted,
  MAX_CAMPAIGN_RECIPIENTS,
  recipientRoom,
  toUploadInputs,
  uploadInChunks,
  type TChunkedUpload,
} from './recipient-import'
import { RecipientImportSummary } from './recipient-import-summary'

const MAX_FILE_BYTES = 10 * 1024 * 1024
const OUTCOME_ISSUES = 10
const PASTE_PLACEHOLDER = [
  'jane@acme.ai',
  'Raj Patel <raj@beta.io>',
  'lee@gamma.dev, company=Gamma, role=CTO',
].join('\n')

type TSource = 'paste' | 'csv'
type TCsvFile = { name: string; size: number; text: string }

function UploadOutcome({ outcome }: { outcome: TChunkedUpload }) {
  const { result, uploaded, failed } = outcome
  const error = outcome.error === null ? null : errorMessage(outcome.error)
  const notes = [
    result.duplicates > 0 &&
      `${result.duplicates} already on the list or repeated, so not added again`,
    result.suppressed > 0 &&
      `${result.suppressed} on the suppression list, kept as skipped so they are never emailed`,
    result.invalid.length > 0 && `${result.invalid.length} rejected`,
  ].filter((note): note is string => typeof note === 'string')

  return (
    <Alert variant={error ? 'destructive' : 'default'}>
      {error ? <CircleAlertIcon /> : <CircleCheckIcon />}
      <AlertTitle>
        {error
          ? `Stopped after ${uploaded} of ${uploaded + failed} recipients`
          : `Added ${result.inserted} recipient${result.inserted === 1 ? '' : 's'}`}
      </AlertTitle>
      <AlertDescription>
        {error && <p>{error}</p>}
        {notes.length > 0 && <p>{notes.join('. ')}.</p>}
        {result.invalid.length > 0 && (
          <ul className="list-disc space-y-0.5 pl-4">
            {result.invalid.slice(0, OUTCOME_ISSUES).map((issue) => (
              <li key={`${issue.index}-${issue.email}`}>
                <span className="font-mono">{issue.email}</span>: {issue.reason}
              </li>
            ))}
          </ul>
        )}
        {uploaded > 0 && <p>The campaign now has {result.total} recipients.</p>}
      </AlertDescription>
    </Alert>
  )
}

type TCampaignRecipientsStepProps = {
  campaign: TCampaign
  search: TCampaignSearch
  onSearchChange: (patch: Partial<TCampaignSearch>) => void
  onContinue: () => void
}

export function CampaignRecipientsStep({
  campaign,
  search,
  onSearchChange,
  onContinue,
}: TCampaignRecipientsStepProps) {
  const upload = useUploadRecipients()
  const clear = useClearRecipients()
  const inputRef = useRef<HTMLInputElement>(null)
  const [source, setSource] = useState<TSource>('paste')
  const [pasted, setPasted] = useState('')
  const [file, setFile] = useState<TCsvFile | null>(null)
  const [mode, setMode] = useState<TRecipientUploadMode>('append')
  const [uploading, setUploading] = useState(false)
  const [outcome, setOutcome] = useState<TChunkedUpload | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)
  const [dragging, setDragging] = useState(false)
  const deferredPaste = useDeferredValue(pasted)
  const imported = useMemo(
    () => (source === 'paste' ? importPasted(deferredPaste) : importCsv(file?.text ?? '')),
    [source, deferredPaste, file],
  )
  const used = useMemo(
    () => customVariablesIn(campaign.subject_template, campaign.body_template),
    [campaign.subject_template, campaign.body_template],
  )
  const missing = useMemo(() => missingCounts(imported.recipients, used), [imported, used])
  const total = campaign.counts.total
  const effectiveMode: TRecipientUploadMode = total > 0 ? mode : 'append'
  const room = recipientRoom(effectiveMode, total)
  const ready = imported.recipients.length
  const canUpload = ready > 0 && ready <= room && imported.error === null && !uploading

  const readFile = (selected: File | undefined) => {
    if (!selected) {
      return
    }
    if (selected.size > MAX_FILE_BYTES) {
      toast.error(`Could not read ${selected.name}`, {
        description: 'Use a file of 10 MB or less.',
      })
      return
    }
    selected.text().then(
      (text) => {
        setFile({ name: selected.name, size: selected.size, text })
        setOutcome(null)
      },
      (error: unknown) =>
        toast.error(`Could not read ${selected.name}`, { description: errorMessage(error) }),
    )
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    readFile(event.dataTransfer.files[0])
  }

  const startUpload = async () => {
    setUploading(true)
    setOutcome(null)
    const result = await uploadInChunks(
      chunkRecipients(toUploadInputs(imported.recipients)),
      effectiveMode,
      (chunkMode, recipients) =>
        upload.mutateAsync({ id: campaign.id, mode: chunkMode, recipients }),
    )
    setUploading(false)
    setOutcome(result)
    if (result.error === null) {
      setPasted('')
      setFile(null)
      setMode('append')
    }
  }

  const clearRecipients = () => {
    setConfirmClear(false)
    clear.mutate(campaign.id, {
      onSuccess: () => {
        toast('Recipients removed')
        setOutcome(null)
      },
      onError: (error) =>
        toast.error('Could not remove the recipients', { description: errorMessage(error) }),
    })
  }

  return (
    <>
      <Card className={cn(PAGE_GUTTER, 'gap-0 py-0')}>
        <CardHeader className="border-b py-4">
          <CardTitle>Add recipients</CardTitle>
          <CardDescription>
            Up to {MAX_CAMPAIGN_RECIPIENTS} per campaign. Duplicates are dropped and suppressed
            addresses are skipped automatically.
          </CardDescription>
          <CardAction>
            <Badge variant="secondary" className="tabular-nums">
              {total} / {MAX_CAMPAIGN_RECIPIENTS}
            </Badge>
          </CardAction>
        </CardHeader>
        <CardContent className="py-4">
          <FieldGroup className="gap-4">
            <Tabs
              value={source}
              onValueChange={(value) => {
                if (value === 'paste' || value === 'csv') {
                  setSource(value)
                  setOutcome(null)
                }
              }}
            >
              <TabsList>
                <TabsTrigger value="paste">
                  <ClipboardPasteIcon />
                  Paste
                </TabsTrigger>
                <TabsTrigger value="csv">
                  <FileSpreadsheetIcon />
                  Upload CSV
                </TabsTrigger>
              </TabsList>
              <TabsContent value="paste" className="pt-2">
                <Field>
                  <FieldLabel htmlFor="campaign-paste" className="sr-only">
                    Recipients, one per line
                  </FieldLabel>
                  <Textarea
                    id="campaign-paste"
                    spellCheck={false}
                    className="max-h-96 min-h-40 font-mono text-xs leading-relaxed"
                    placeholder={PASTE_PLACEHOLDER}
                    value={pasted}
                    onChange={(event) => {
                      setPasted(event.target.value)
                      setOutcome(null)
                    }}
                  />
                  <FieldDescription>
                    One per line: an address, Name &lt;address&gt;, or an address followed by
                    key=value pairs. Copying cells from a spreadsheet? Include the header row with
                    an email column.
                  </FieldDescription>
                </Field>
              </TabsContent>
              <TabsContent value="csv" className="pt-2">
                <Field>
                  <div
                    className={cn(
                      'flex flex-wrap items-center gap-3 rounded-lg border border-dashed p-4 transition-colors',
                      dragging && 'border-primary bg-primary/5',
                    )}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setDragging(true)
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={onDrop}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => inputRef.current?.click()}
                    >
                      <FileSpreadsheetIcon />
                      {file ? 'Choose another file' : 'Choose a CSV file'}
                    </Button>
                    <FieldDescription className="text-xs">
                      {file
                        ? `${file.name} (${formatBytes(file.size)})`
                        : 'Or drop it here. Excel and Google Sheets exports both work.'}
                    </FieldDescription>
                    <input
                      ref={inputRef}
                      type="file"
                      accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain"
                      hidden
                      aria-label="CSV file"
                      onChange={(event) => {
                        readFile(event.target.files?.[0])
                        event.target.value = ''
                      }}
                    />
                  </div>
                  <FieldDescription>
                    The first row names the columns and must include email. A name column fills{' '}
                    {'{{name}}'}, {'{{first_name}}'} and {'{{last_name}}'}. Every other column
                    becomes a variable, so Company becomes {'{{company}}'}.
                  </FieldDescription>
                </Field>
              </TabsContent>
            </Tabs>
            <RecipientImportSummary imported={imported} missing={missing} room={room} />
            {outcome && <UploadOutcome outcome={outcome} />}
          </FieldGroup>
        </CardContent>
        <CardFooter className="flex-wrap justify-end gap-2 border-t">
          {total > 0 && (
            <Select
              value={mode}
              onValueChange={(value) => setMode(value === 'replace' ? 'replace' : 'append')}
            >
              <SelectTrigger className="w-full sm:mr-auto sm:w-60" aria-label="How to add them">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="append">Add to the current list</SelectItem>
                <SelectItem value="replace">Replace the current list</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Button disabled={!canUpload} onClick={() => void startUpload()}>
            {uploading ? <Spinner /> : <UploadIcon />}
            {effectiveMode === 'replace'
              ? `Replace with ${ready}`
              : `Add ${ready} recipient${ready === 1 ? '' : 's'}`}
          </Button>
        </CardFooter>
      </Card>
      <CampaignRecipientsTable
        campaign={campaign}
        search={search}
        onSearchChange={onSearchChange}
        live={false}
        statusTabs={false}
        className="mb-0"
        actions={
          total > 0 && (
            <Button
              variant="outline"
              disabled={clear.isPending}
              onClick={() => setConfirmClear(true)}
            >
              {clear.isPending ? <Spinner /> : <Trash2Icon />}
              Remove all
            </Button>
          )
        }
      />
      <div className={cn(PAGE_GUTTER, 'mb-6 flex justify-end')}>
        <Button onClick={onContinue}>
          Next: review
          <ArrowRightIcon />
        </Button>
      </div>
      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Remove every recipient?"
        description={`All ${total} recipients are removed from this draft. You can import them again.`}
        confirmLabel="Remove all"
        destructive
        onConfirm={clearRecipients}
      />
    </>
  )
}
