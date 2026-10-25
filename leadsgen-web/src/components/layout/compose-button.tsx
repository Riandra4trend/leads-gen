import { SquarePenIcon } from 'lucide-react'
import { useCompose } from '@/components/features/mail/compose/compose-provider'
import { Kbd } from '@/components/ui/kbd'
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar'

export function ComposeButton() {
  const { openCompose } = useCompose()
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip="Compose (C)"
          className="bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground active:bg-primary/90 active:text-primary-foreground"
          onClick={() => openCompose()}
        >
          <SquarePenIcon />
          <span>Compose</span>
          <Kbd className="bg-primary-foreground/20 text-primary-foreground ml-auto">C</Kbd>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
