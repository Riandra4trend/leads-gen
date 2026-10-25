import { ItemDescription } from '@/components/ui/item'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { formatDateTime, formatRelative, formatUtcDateTime } from '@/libs/datetime'

export function TimeCell({ iso }: { iso: string | null }) {
  if (!iso) {
    return <ItemDescription>-</ItemDescription>
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <ItemDescription className="whitespace-nowrap tabular-nums">
          {formatRelative(iso)}
        </ItemDescription>
      </TooltipTrigger>
      <TooltipContent>
        {formatDateTime(iso)} ({formatUtcDateTime(iso)})
      </TooltipContent>
    </Tooltip>
  )
}
