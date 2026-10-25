import { DownloadIcon, PaperclipIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { FieldLegend, FieldSet } from '@/components/ui/field'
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
import { formatBytes } from '@/libs/datetime'

export type TAttachmentListItem = {
  key: string
  filename: string
  sizeBytes: number
  note?: string | null
  href?: string
  downloading?: boolean
  onDownload?: () => void
}

type TAttachmentListProps = {
  items: TAttachmentListItem[]
  notice?: string | null
}

export function AttachmentList({ items, notice }: TAttachmentListProps) {
  if (items.length === 0 && !notice) {
    return null
  }
  return (
    <FieldSet>
      <FieldLegend variant="label">Attachments</FieldLegend>
      {notice && <ItemDescription>{notice}</ItemDescription>}
      <ItemGroup className="gap-1">
        {items.map((item) => (
          <Item key={item.key} variant="outline" size="xs">
            <ItemMedia variant="icon">
              <PaperclipIcon />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle className="truncate">{item.filename}</ItemTitle>
              {item.note && <ItemDescription>{item.note}</ItemDescription>}
            </ItemContent>
            <ItemDescription className="tabular-nums">
              {formatBytes(item.sizeBytes)}
            </ItemDescription>
            <ItemActions>
              {item.href && (
                <Button asChild variant="ghost" size="icon-xs">
                  <a
                    href={item.href}
                    download={item.filename}
                    aria-label={`Download ${item.filename}`}
                  >
                    <DownloadIcon />
                  </a>
                </Button>
              )}
              {item.onDownload && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={item.downloading}
                  aria-label={`Download ${item.filename}`}
                  onClick={item.onDownload}
                >
                  {item.downloading ? <Spinner /> : <DownloadIcon />}
                </Button>
              )}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </FieldSet>
  )
}
