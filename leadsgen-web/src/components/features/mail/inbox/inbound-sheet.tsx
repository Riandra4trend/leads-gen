import { ChevronDownIcon, CircleAlertIcon } from 'lucide-react'
import { useEffect, useRef } from 'react'
import {
  inboundAttachmentUrl,
  useInbound,
  useMarkRead,
  type TForwardStatus,
  type TInbound,
  type TNotStoredReason,
} from '@/apis/inbox'
import { AttachmentList } from '@/components/features/mail/messages/attachment-list'
import { TONE_CLASSES, type TTone } from '@/components/features/shared/tone'
import { ThreadList } from '@/components/features/mail/messages/thread-list'
import { ConfirmDialog } from '@/components/features/shared/confirm-dialog'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FieldGroup } from '@/components/ui/field'
import { Item, ItemContent } from '@/components/ui/item'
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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { errorMessage } from '@/libs/axios'
import { formatDateTime, formatUtcDateTime } from '@/libs/datetime'
import { INBOUND_ACTION_COPY, useInboundActions, type TInboundAction } from './inbox-actions'
import { InboundBody } from './inbound-body'
import { senderLabel } from './inbox-columns'

const FORWARD_STYLES: Record<TForwardStatus, { label: string; tone: TTone }> = {
  forwarded: { label: 'Forwarded to Gmail', tone: 'success' },
  failed: { label: 'Not forwarded', tone: 'destructive' },
  pending: { label: 'Forwarding', tone: 'muted' },
  not_configured: { label: 'Forwarding is off', tone: 'warning' },
  not_forwardable: { label: 'Not forwardable', tone: 'warning' },
}

const NOT_STORED_NOTES: Record<TNotStoredReason, string> = {
  too_large: 'Too large to keep here (over 2 MB). It is in the forwarded copy.',
  count_limit: 'Only the first 10 attachments are kept. It is in the forwarded copy.',
  kv_budget: 'Not kept because the daily storage limit was reached.',
  kv_error: 'Could not be stored. It is in the forwarded copy.',
  expired: 'Removed after 90 days.',
}

const FOOTER_ACTIONS: TInboundAction[] = ['reply', 'reply_all']

function HeaderRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono text-xs leading-5 break-all">{value}</dd>
    </>
  )
}

function InboundDetails({ message }: { message: TInbound }) {
  return (
    <FieldGroup className="gap-5 p-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <HeaderRow
          label="From"
          value={
            message.from_name && message.from_address
              ? `${message.from_name} <${message.from_address}>`
              : (message.from_address ?? message.envelope_from)
          }
        />
        <HeaderRow label="To" value={message.to.join(', ') || message.envelope_to} />
        {message.cc.length > 0 && <HeaderRow label="Cc" value={message.cc.join(', ')} />}
        {message.reply_to && <HeaderRow label="Reply-To" value={message.reply_to} />}
        <HeaderRow label="Delivered to" value={message.envelope_to} />
        <HeaderRow
          label="Received"
          value={`${formatDateTime(message.received_at)} (${formatUtcDateTime(message.received_at)})`}
        />
      </dl>
      {message.forward_status === 'failed' && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>This message was not forwarded to Gmail</AlertTitle>
          <AlertDescription>
            {message.forward_error ?? 'Read it here. Gmail did not get a copy.'}
          </AlertDescription>
        </Alert>
      )}
      <InboundBody key={message.id} message={message} />
      <AttachmentList
        notice={
          message.parse_status === 'headers_only'
            ? 'Attachments are in the forwarded Gmail copy.'
            : null
        }
        items={message.attachments.map((attachment) => ({
          key: String(attachment.position),
          filename: attachment.filename,
          sizeBytes: attachment.size_bytes,
          note: attachment.stored
            ? null
            : attachment.not_stored_reason
              ? NOT_STORED_NOTES[attachment.not_stored_reason]
              : 'Not stored',
          href: attachment.stored
            ? inboundAttachmentUrl(message.id, attachment.position)
            : undefined,
        }))}
      />
      {message.auth_results && (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="group -ml-2">
              Authentication results
              <ChevronDownIcon className="transition-transform group-data-[state=open]:rotate-180" />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <Item variant="muted" className="items-start">
              <ItemContent className="min-w-0">
                <p className="font-mono text-xs break-all whitespace-pre-wrap">
                  {message.auth_results}
                </p>
              </ItemContent>
            </Item>
          </CollapsibleContent>
        </Collapsible>
      )}
      <ThreadList items={message.thread} currentId={message.id} />
    </FieldGroup>
  )
}

type TInboundSheetProps = {
  id: string | null
  onClose: () => void
}

export function InboundSheet({ id, onClose }: TInboundSheetProps) {
  const inbound = useInbound(id)
  const { mutate: markRead } = useMarkRead()
  const actions = useInboundActions({ onReplyStarted: onClose })
  const markedRef = useRef<string | null>(null)
  const data = inbound.data

  useEffect(() => {
    if (data && !data.is_read && markedRef.current !== data.id) {
      markedRef.current = data.id
      markRead(data.id)
    }
  }, [data, markRead])

  const forward = data ? FORWARD_STYLES[data.forward_status] : null

  return (
    <Sheet open={id !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b">
          <SheetTitle className="pr-8">
            {data ? data.subject || '(no subject)' : 'Message'}
          </SheetTitle>
          <SheetDescription className="break-all">
            {data ? `From ${senderLabel(data)}` : 'Loading the message'}
          </SheetDescription>
          {data && forward && (
            <ButtonGroup className="flex-wrap items-center gap-2">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Badge variant="outline" className={cn(TONE_CLASSES[forward.tone])}>
                    {forward.label}
                  </Badge>
                </TooltipTrigger>
                <TooltipContent>
                  {data.forward_error ?? 'Email Routing keeps sending a copy to Gmail.'}
                </TooltipContent>
              </Tooltip>
              <Badge variant="outline" className="font-mono">
                {data.envelope_to}
              </Badge>
              {data.replied && (
                <Badge variant="outline" className="text-muted-foreground">
                  Replied
                </Badge>
              )}
            </ButtonGroup>
          )}
        </SheetHeader>
        {inbound.isPending && (
          <FieldGroup className="gap-4 p-4">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-64 w-full" />
          </FieldGroup>
        )}
        {inbound.isError && (
          <FieldGroup className="p-4">
            <Alert variant="destructive">
              <AlertTitle>Could not load this message</AlertTitle>
              <AlertDescription>{errorMessage(inbound.error)}</AlertDescription>
            </Alert>
          </FieldGroup>
        )}
        {data && (
          <>
            <ScrollArea className="min-h-0 flex-1">
              <InboundDetails message={data} />
            </ScrollArea>
            <SheetFooter className="flex-row flex-wrap items-center justify-end border-t">
              {FOOTER_ACTIONS.map((action) => {
                const { label, icon: Icon } = INBOUND_ACTION_COPY[action]
                return (
                  <Button
                    key={action}
                    type="button"
                    variant={action === 'reply' ? 'default' : 'outline'}
                    disabled={actions.pending}
                    onClick={() => actions.execute(action, data)}
                  >
                    <Icon />
                    {label}
                  </Button>
                )
              })}
              <Button
                type="button"
                variant="outline"
                disabled={actions.pending}
                onClick={() => {
                  actions.execute(data.archived ? 'unarchive' : 'archive', data)
                  if (!data.archived) {
                    onClose()
                  }
                }}
              >
                {data.archived ? 'Move to Inbox' : 'Archive'}
              </Button>
            </SheetFooter>
          </>
        )}
        <ConfirmDialog {...actions.confirmProps} />
      </SheetContent>
    </Sheet>
  )
}
