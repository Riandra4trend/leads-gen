import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'

type TPageHeaderProps = {
  title: string
  description: string
  className?: string
  actions?: ReactNode
}

export function PageHeader({ title, description, className, actions }: TPageHeaderProps) {
  return (
    <Item className={cn('w-auto p-0', className)}>
      <ItemContent>
        <ItemTitle className="text-xl font-semibold tracking-tight">{title}</ItemTitle>
        <ItemDescription className="line-clamp-none">{description}</ItemDescription>
      </ItemContent>
      {actions && <ItemActions>{actions}</ItemActions>}
    </Item>
  )
}
