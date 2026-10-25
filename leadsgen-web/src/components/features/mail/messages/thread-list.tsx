import { Link } from '@tanstack/react-router'
import { ArrowDownLeftIcon, ArrowUpRightIcon } from 'lucide-react'
import type { TThreadItem } from '@/apis/messages'
import { useCompose } from '@/components/features/mail/compose/compose-provider'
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
import { formatDateTime } from '@/libs/datetime'

type TThreadListProps = {
  items: TThreadItem[]
  currentId: string
}

function ThreadEntry({ item, current }: { item: TThreadItem; current: boolean }) {
  return (
    <>
      <ItemMedia variant="icon">
        {item.type === 'inbound' ? <ArrowDownLeftIcon /> : <ArrowUpRightIcon />}
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="truncate">{item.subject || '(no subject)'}</ItemTitle>
        <ItemDescription className="truncate">
          {current
            ? 'This message'
            : (item.from ?? (item.type === 'inbound' ? 'Unknown sender' : 'You'))}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <ItemDescription className="text-xs whitespace-nowrap">
          {formatDateTime(item.at)}
        </ItemDescription>
      </ItemActions>
    </>
  )
}

function ThreadLink({ item }: { item: TThreadItem }) {
  const { openCompose } = useCompose()
  if (item.type === 'inbound') {
    return (
      <Item asChild variant="outline" size="xs">
        <Link to="/mail/inbox" search={{ id: item.id }}>
          <ThreadEntry item={item} current={false} />
        </Link>
      </Item>
    )
  }
  if (item.status === 'draft') {
    return (
      <Item asChild variant="outline" size="xs" className="hover:bg-muted cursor-pointer text-left">
        <button type="button" onClick={() => openCompose({ draftId: item.id })}>
          <ThreadEntry item={item} current={false} />
        </button>
      </Item>
    )
  }
  if (item.status === 'scheduled') {
    return (
      <Item asChild variant="outline" size="xs">
        <Link to="/mail/scheduled" search={{ id: item.id }}>
          <ThreadEntry item={item} current={false} />
        </Link>
      </Item>
    )
  }
  const tab = item.status === 'failed' ? 'failed' : item.status === 'sent' ? undefined : 'outbox'
  return (
    <Item asChild variant="outline" size="xs">
      <Link to="/mail/sent" search={{ tab, id: item.id }}>
        <ThreadEntry item={item} current={false} />
      </Link>
    </Item>
  )
}

export function ThreadList({ items, currentId }: TThreadListProps) {
  if (items.length <= 1) {
    return null
  }
  return (
    <FieldSet>
      <FieldLegend variant="label">Conversation</FieldLegend>
      <ItemGroup className="gap-1">
        {items.map((item) =>
          item.id === currentId ? (
            <Item key={`${item.type}-${item.id}`} variant="muted" size="xs">
              <ThreadEntry item={item} current />
            </Item>
          ) : (
            <ThreadLink key={`${item.type}-${item.id}`} item={item} />
          ),
        )}
      </ItemGroup>
    </FieldSet>
  )
}
