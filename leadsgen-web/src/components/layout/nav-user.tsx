import { Link } from '@tanstack/react-router'
import { ChevronsUpDownIcon, KeyRoundIcon, LogOutIcon, UserRoundIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { useLogout } from '@/apis/auth'
import { useSettings } from '@/apis/settings'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Item, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from '@/components/ui/sidebar'
import { errorMessage } from '@/libs/axios'
import { ChangePasswordDialog } from './change-password-dialog'

function initialsOf(name: string | null, email: string): string {
  const source = name?.trim() || email.split('@')[0]
  return source
    .split(/[\s._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('')
}

export function NavUser() {
  const { data: settings } = useSettings()
  const { isMobile } = useSidebar()
  const logout = useLogout()
  const [changingPassword, setChangingPassword] = useState(false)
  const user = settings?.user

  if (!user) {
    return null
  }

  const signOut = () =>
    logout.mutate(undefined, {
      onError: (error) => toast.error('Could not log out', { description: errorMessage(error) }),
    })

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              tooltip={user.name || user.email}
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <Avatar className="rounded-md">
                <AvatarFallback className="rounded-md">
                  {initialsOf(user.name, user.email)}
                </AvatarFallback>
              </Avatar>
              <Item size="xs" className="min-w-0 flex-1 p-0">
                <ItemContent className="min-w-0 gap-0">
                  <ItemTitle className="truncate">{user.name || user.email}</ItemTitle>
                  <ItemDescription className="truncate text-xs">{user.email}</ItemDescription>
                </ItemContent>
              </Item>
              <ChevronsUpDownIcon className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            side={isMobile ? 'bottom' : 'right'}
            align="end"
            className="min-w-56"
          >
            <DropdownMenuLabel className="truncate">{user.email}</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link to="/settings/account">
                <UserRoundIcon />
                Account settings
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setChangingPassword(true)}>
              <KeyRoundIcon />
              Change password
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={logout.isPending} onSelect={signOut}>
              <LogOutIcon />
              Log out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <ChangePasswordDialog open={changingPassword} onOpenChange={setChangingPassword} />
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
