import { CircleAlertIcon, TriangleAlertIcon } from 'lucide-react'
import { TONE_CLASSES } from '@/components/features/shared/tone'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { missingLines } from './campaign-builder'
import {
  MAX_CAMPAIGN_RECIPIENTS,
  type TImportedRecipient,
  type TImportIssue,
  type TRecipientImport,
} from './recipient-import'

const PREVIEW_ROWS = 20
const PREVIEW_VARIABLES = 4

function PreviewTable({
  recipients,
  variables,
}: {
  recipients: TImportedRecipient[]
  variables: string[]
}) {
  const shown = variables.slice(0, PREVIEW_VARIABLES)
  return (
    <FieldSet>
      <FieldLegend variant="label">
        Preview of the first {Math.min(PREVIEW_ROWS, recipients.length)}
      </FieldLegend>
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Email</TableHead>
              <TableHead>Name</TableHead>
              {shown.map((key) => (
                <TableHead key={key} className="font-mono">
                  {key}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {recipients.slice(0, PREVIEW_ROWS).map((recipient) => (
              <TableRow key={recipient.email}>
                <TableCell className="max-w-56 truncate font-mono text-xs">
                  {recipient.email}
                </TableCell>
                <TableCell className="max-w-40 truncate">{recipient.name ?? '-'}</TableCell>
                {shown.map((key) => (
                  <TableCell key={key} className="max-w-40 truncate">
                    {recipient.variables[key] ?? '-'}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {variables.length > shown.length && (
        <FieldDescription className="text-xs">
          Also imported: {variables.slice(PREVIEW_VARIABLES).join(', ')}.
        </FieldDescription>
      )}
    </FieldSet>
  )
}

function InvalidTable({ issues, label }: { issues: TImportIssue[]; label: string }) {
  return (
    <FieldSet>
      <FieldLegend variant="label">
        {issues.length === 1 ? '1 entry needs fixing' : `${issues.length} entries need fixing`}
      </FieldLegend>
      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-16">{label}</TableHead>
              <TableHead>Value</TableHead>
              <TableHead>Problem</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {issues.slice(0, PREVIEW_ROWS).map((issue, index) => (
              <TableRow key={`${issue.row}-${index}`}>
                <TableCell className="tabular-nums">{issue.row}</TableCell>
                <TableCell className="max-w-56 truncate font-mono text-xs">{issue.value}</TableCell>
                <TableCell className="text-destructive">{issue.reason}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {issues.length > PREVIEW_ROWS && (
        <FieldDescription className="text-xs">
          And {issues.length - PREVIEW_ROWS} more. Fix them in your list and import again, or upload
          the rest without them.
        </FieldDescription>
      )}
    </FieldSet>
  )
}

type TRecipientImportSummaryProps = {
  imported: TRecipientImport
  missing: Record<string, number>
  room: number
}

export function RecipientImportSummary({ imported, missing, room }: TRecipientImportSummaryProps) {
  if (imported.error) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon />
        <AlertTitle>This list cannot be imported</AlertTitle>
        <AlertDescription>{imported.error}</AlertDescription>
      </Alert>
    )
  }
  const ready = imported.recipients.length
  if (ready === 0 && imported.invalid.length === 0 && imported.duplicates === 0) {
    return null
  }
  const missingText = missingLines(missing)

  return (
    <FieldGroup className="gap-4">
      <div className="flex flex-wrap gap-2">
        <Badge variant="outline" className={TONE_CLASSES.success}>
          {ready} ready
        </Badge>
        {imported.duplicates > 0 && (
          <Badge variant="outline" className={TONE_CLASSES.muted}>
            {imported.duplicates} duplicate{imported.duplicates === 1 ? '' : 's'} removed
          </Badge>
        )}
        {imported.invalid.length > 0 && (
          <Badge variant="outline" className={TONE_CLASSES.destructive}>
            {imported.invalid.length} to fix
          </Badge>
        )}
        {imported.variables.length > 0 && (
          <Badge variant="secondary" className="max-w-full justify-start">
            <span className="truncate">Variables: {imported.variables.join(', ')}</span>
          </Badge>
        )}
      </div>
      {ready > room && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Too many recipients</AlertTitle>
          <AlertDescription>
            {room === 0
              ? `This campaign already has ${MAX_CAMPAIGN_RECIPIENTS} recipients, the most it can hold. Replace the list instead.`
              : `Only ${room} more fit, because a campaign holds at most ${MAX_CAMPAIGN_RECIPIENTS}. Remove ${ready - room} from the list or replace the current recipients.`}
          </AlertDescription>
        </Alert>
      )}
      {imported.warnings.length > 0 && (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Some columns are skipped</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-4">
              {imported.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {missingText.length > 0 && (
        <Alert>
          <TriangleAlertIcon />
          <AlertTitle>Some rows have no value for a placeholder in your message</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-0.5 pl-4">
              {missingText.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <p>You can skip those recipients when you launch.</p>
          </AlertDescription>
        </Alert>
      )}
      {ready > 0 && (
        <PreviewTable recipients={imported.recipients} variables={imported.variables} />
      )}
      {imported.invalid.length > 0 && (
        <InvalidTable
          issues={imported.invalid}
          label={imported.format === 'table' ? 'Row' : 'Line'}
        />
      )}
    </FieldGroup>
  )
}
