import { HourglassIcon, ImageOffIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { TInbound } from '@/apis/inbox'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Field, FieldLegend, FieldSet } from '@/components/ui/field'
import { Item, ItemContent } from '@/components/ui/item'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { documentFor, sanitizeEmailHtml } from '@/libs/email-html'
import { SafeHtmlFrame } from './safe-html-frame'
import { useCidImages } from './use-cid-images'

const PENDING_TOO_LONG_MS = 2 * 60_000

type TBodyTab = 'text' | 'html'

type TNotice = { key: string; title: string; description: string; warning?: boolean }

function noticesFor(message: TInbound, now: number = Date.now()): TNotice[] {
  const notices: TNotice[] = []
  if (message.parse_status === 'headers_only') {
    notices.push({
      key: 'headers',
      title: 'Only the headers were stored',
      description: 'This message was too large to read here. Open the forwarded copy in Gmail.',
    })
  }
  if (message.parse_status === 'failed') {
    notices.push({
      key: 'failed',
      title: 'This message could not be read',
      description: message.parse_error ?? 'Open the forwarded copy in Gmail.',
      warning: true,
    })
  }
  if (
    message.parse_status === 'pending' &&
    now - Date.parse(message.received_at) > PENDING_TOO_LONG_MS
  ) {
    notices.push({
      key: 'pending',
      title: 'Still processing',
      description: 'The body has not been stored yet. Check the forwarded copy in Gmail.',
    })
  }
  if (message.text_truncated) {
    notices.push({
      key: 'truncated',
      title: 'The text was shortened',
      description: 'Only the first 64 KB are shown. The full message is in the forwarded copy.',
    })
  }
  if (message.html_omitted) {
    notices.push({
      key: 'omitted',
      title: 'The HTML version is not available',
      description: 'It was too large to keep, or it was removed after 30 days.',
    })
  }
  return notices
}

export function InboundBody({ message }: { message: TInbound }) {
  const hasText = Boolean(message.text_body)
  const hasHtml = Boolean(message.html_body)
  const [tab, setTab] = useState<TBodyTab>(hasText || !hasHtml ? 'text' : 'html')
  const [remoteImages, setRemoteImages] = useState(false)
  const showHtml = hasHtml && tab === 'html'
  const inlineImages = useCidImages(message, showHtml)
  const sanitized = useMemo(
    () =>
      showHtml
        ? sanitizeEmailHtml(message.html_body ?? '', {
            remoteImages,
            inlineImages: inlineImages.data,
          })
        : null,
    [showHtml, message.html_body, remoteImages, inlineImages.data],
  )
  const srcDoc = useMemo(
    () => (sanitized ? documentFor(sanitized.html, { remoteImages }) : ''),
    [sanitized, remoteImages],
  )
  const notices = noticesFor(message)

  return (
    <FieldSet>
      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value === 'html' ? 'html' : 'text')}
        className="gap-3"
      >
        <Field orientation="horizontal" className="justify-between gap-2">
          <FieldLegend variant="label" className="mb-0">
            Message
          </FieldLegend>
          {hasHtml && (
            <TabsList>
              <TabsTrigger value="text">Text</TabsTrigger>
              <TabsTrigger value="html">HTML</TabsTrigger>
            </TabsList>
          )}
        </Field>
        {notices.map((notice) => (
          <Alert key={notice.key}>
            {notice.key === 'pending' ? (
              <HourglassIcon />
            ) : notice.warning ? (
              <TriangleAlertIcon />
            ) : (
              <InfoIcon />
            )}
            <AlertTitle>{notice.title}</AlertTitle>
            <AlertDescription>{notice.description}</AlertDescription>
          </Alert>
        ))}
        <TabsContent value="text">
          <Item variant="muted" className="items-start">
            <ItemContent className="min-w-0">
              <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                {message.text_body || 'This message has no text part.'}
              </p>
            </ItemContent>
          </Item>
        </TabsContent>
        {hasHtml && (
          <TabsContent value="html" className="flex flex-col gap-3">
            {sanitized && sanitized.blockedImages > 0 && !remoteImages && (
              <Alert>
                <ImageOffIcon />
                <AlertTitle>Remote images are hidden to protect your privacy</AlertTitle>
                <AlertDescription>Senders can track when you open a message.</AlertDescription>
                <AlertAction>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setRemoteImages(true)}
                  >
                    Show images
                  </Button>
                </AlertAction>
              </Alert>
            )}
            {showHtml && <SafeHtmlFrame srcDoc={srcDoc} />}
          </TabsContent>
        )}
      </Tabs>
    </FieldSet>
  )
}
