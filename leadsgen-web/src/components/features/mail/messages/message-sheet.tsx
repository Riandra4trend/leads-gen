import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleIcon,
  ClockIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { useDownloadAttachment } from '@/apis/attachments'
import { useMessage, type TMessage } from '@/apis/messages'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from '@/components/ui/item'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { errorMessage } from '@/libs/axios'
import { formatDateTime, formatUtcDateTime } from '@/libs/datetime'
import { AttachmentList } from './attachment-list'
import { ACTION_COPY, actionsFor, useMessageActions } from './message-actions'
import { DELIVERY_STYLES, KIND_LABELS, MessageStatusBadge } from './message-status-badge'
import { ThreadList } from './thread-list'

type TTimelineEntry = {
  key: string
  label: string
  at: string | null
  detail?: string | null
  icon: LucideIcon
}

function fromLabel(message: TMessage): string {
  return message.from_name
    ? `${message.from_name} <${message.from_address}>`
    : message.from_address || 'No sender'
}

function timelineOf(message: TMessage): TTimelineEntry[] {
  const author = message.created_by?.name || message.created_by?.email
  const entries: TTimelineEntry[] = [
    {
      key: 'created',
      label: author ? `Created by ${author}` : 'Created',
      at: message.created_at,
      icon: CircleIcon,
    },
  ]
  if (message.scheduled_at) {
    entries.push({
      key: 'scheduled',
      label: 'Scheduled',
      at: message.scheduled_at,
      icon: ClockIcon,
    })
  }
  if (message.attempts > 0) {
    entries.push({
      key: 'attempts',
      label: `${message.attempts} of ${message.max_attempts} attempts`,
      at: null,
      detail: message.status === 'sent' ? null : message.last_error,
      icon: RotateCcwIcon,
    })
  }
  if (message.status === 'queued' && message.next_attempt_at) {
    entries.push({
      key: 'next',
      label: 'Next attempt',
      at: message.next_attempt_at,
      icon: ClockIcon,
    })
  }
  if (message.sent_at) {
    entries.push({ key: 'sent', label: 'Sent', at: message.sent_at, icon: CircleCheckIcon })
  }
  if (message.delivery_status) {
    entries.push({
      key: 'delivery',
      label: DELIVERY_STYLES[message.delivery_status].label,
      at: message.delivery_updated_at,
      detail: message.delivery_detail,
      icon: message.delivery_status === 'delivered' ? CircleCheckIcon : TriangleAlertIcon,
    })
  }
  if (message.failed_at) {
    entries.push({
      key: 'failed',
      label: 'Failed',
      at: message.failed_at,
      detail: message.last_error,
      icon: CircleAlertIcon,
    })
  }
  if (message.canceled_at) {
    entries.push({ key: 'canceled', label: 'Canceled', at: message.canceled_at, icon: CircleIcon })
  }
  return entries
}

function HeaderRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono text-xs leading-5 break-all">{value}</dd>
    </>
  )
}

function MessageDetails({ message }: { message: TMessage }) {
  const download = useDownloadAttachment()
  const timeline = timelineOf(message)
  const retrying = message.status === 'queued' && message.attempts > 0 && message.last_error

  return (
    <FieldGroup className="gap-5 p-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <HeaderRow label="From" value={fromLabel(message)} />
        <HeaderRow label="To" value={message.to.join(', ') || '-'} />
        {message.cc.length > 0 && <HeaderRow label="Cc" value={message.cc.join(', ')} />}
        {message.bcc.length > 0 && <HeaderRow label="Bcc" value={message.bcc.join(', ')} />}
        {message.reply_to && <HeaderRow label="Reply-To" value={message.reply_to} />}
      </dl>
      {message.status === 'failed' && message.last_error && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Not sent</AlertTitle>
          <AlertDescription>{message.last_error}</AlertDescription>
        </Alert>
      )}
      {retrying && (
        <Alert>
          <RotateCcwIcon />
          <AlertTitle>Retrying automatically</AlertTitle>
          <AlertDescription>{message.last_error}</AlertDescription>
        </Alert>
      )}
      <FieldSet>
        <FieldLegend variant="label">Message</FieldLegend>
        <Item variant="muted" className="items-start">
          <ItemContent className="min-w-0">
            <p className="font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
              {message.body_text || '(empty message)'}
            </p>
          </ItemContent>
        </Item>
      </FieldSet>
      <AttachmentList
        items={message.attachments.map((attachment) => ({
          key: attachment.id,
          filename: attachment.filename,
          sizeBytes: attachment.size_bytes,
          downloading: download.isPending && download.variables?.id === attachment.id,
          onDownload: () =>
            download.mutate(attachment, {
              onError: (error) =>
                toast.error('Could not download the attachment', {
                  description: errorMessage(error),
                }),
            }),
        }))}
      />
      <FieldSet>
        <FieldLegend variant="label">Timeline</FieldLegend>
        <ItemGroup className="gap-1">
          {timeline.map(({ key, label, at, detail, icon: Icon }) => (
            <Item key={key} size="xs" className="items-start px-0">
              <ItemMedia variant="icon">
                <Icon className="text-muted-foreground" />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>{label}</ItemTitle>
                {detail && (
                  <ItemDescription className="line-clamp-none break-words">
                    {detail}
                  </ItemDescription>
                )}
              </ItemContent>
              {at && (
                <ItemActions>
                  <ItemDescription
                    className="text-xs whitespace-nowrap"
                    title={formatUtcDateTime(at)}
                  >
                    {formatDateTime(at)}
                  </ItemDescription>
                </ItemActions>
              )}
            </Item>
          ))}
        </ItemGroup>
      </FieldSet>
      <ThreadList items={message.thread} currentId={message.id} />
    </FieldGroup>
  )
}

type TMessageSheetProps = {
  id: string | null
  onClose: () => void
}

export function MessageSheet({ id, onClose }: TMessageSheetProps) {
  const message = useMessage(id)
  const actions = useMessageActions({
    onSettled: (action) => {
      if (action === 'edit' || action === 'delete') {
        onClose()
      }
    },
  })
  const data = message.data

  return (
    <Sheet open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b">
          <SheetTitle className="pr-8">
            {data ? data.subject || '(no subject)' : 'Message'}
          </SheetTitle>
          <SheetDescription className="break-all">
            {data ? `From ${fromLabel(data)}` : 'Loading the message'}
          </SheetDescription>
          {data && (
            <ButtonGroup className="flex-wrap items-center gap-2">
              <MessageStatusBadge message={data} />
              <Badge variant="outline" className="text-muted-foreground">
                {KIND_LABELS[data.kind]}
              </Badge>
              {data.campaign && <Badge variant="secondary">{data.campaign.name}</Badge>}
            </ButtonGroup>
          )}
        </SheetHeader>
        {message.isPending && (
          <FieldGroup className="gap-4 p-4">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-48 w-full" />
            <Skeleton className="h-24 w-full" />
          </FieldGroup>
        )}
        {message.isError && (
          <FieldGroup className="p-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load this message</AlertTitle>
              <AlertDescription>{errorMessage(message.error)}</AlertDescription>
            </Alert>
          </FieldGroup>
        )}
        {data && (
          <>
            <ScrollArea className="min-h-0 flex-1">
              <MessageDetails message={data} />
            </ScrollArea>
            <SheetFooter className="flex-row flex-wrap items-center justify-end border-t">
              {actionsFor(data)
                .filter((action) => action !== 'open')
                .map((action) => {
                  const { label, icon: Icon, destructive } = ACTION_COPY[action]
                  return (
                    <Button
                      key={action}
                      type="button"
                      variant={destructive ? 'destructive' : 'outline'}
                      disabled={actions.pending}
                      onClick={() => actions.execute(action, data)}
                    >
                      <Icon />
                      {label}
                    </Button>
                  )
                })}
            </SheetFooter>
          </>
        )}
        <ConfirmDialog {...actions.confirmProps} />
      </SheetContent>
    </Sheet>
  )
}
