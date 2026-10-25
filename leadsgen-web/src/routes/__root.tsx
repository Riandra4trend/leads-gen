import type { QueryClient } from '@tanstack/react-query'
import { Outlet, createRootRouteWithContext } from '@tanstack/react-router'
import { ComposeProvider } from '@/components/features/mail/compose/compose-provider'
import { AppSidebar } from '@/components/layout/app-sidebar'
import { AppTopbar } from '@/components/layout/app-topbar'
import { SystemBanner } from '@/components/layout/system-banner'
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: RootLayout,
})

function RootLayout() {
  return (
    <TooltipProvider>
      <ComposeProvider>
        <SidebarProvider>
          <AppSidebar />
          <SidebarInset className="min-w-0 gap-4">
            <AppTopbar />
            <SystemBanner />
            <Outlet />
          </SidebarInset>
        </SidebarProvider>
      </ComposeProvider>
      <Toaster position="bottom-right" />
    </TooltipProvider>
  )
}
