import { Hono } from 'hono'
import type { AppBindings, AppHono } from '../contracts/http'
import { registerAttachmentRoutes } from './attachments'
import { registerCampaignRoutes } from './campaigns'
import { registerCountsRoutes } from './counts'
import { registerIdentityRoutes } from './identities'
import { registerInboxRoutes } from './inbox'
import { registerMessageRoutes } from './messages'
import { registerQuotaRoutes } from './quota'
import { registerSuppressionRoutes } from './suppressions'
import { registerTemplateRoutes } from './templates'

export function mailRouter(): AppHono {
  const router = new Hono<AppBindings>()
  registerIdentityRoutes(router)
  registerQuotaRoutes(router)
  registerCountsRoutes(router)
  registerMessageRoutes(router)
  registerAttachmentRoutes(router)
  registerTemplateRoutes(router)
  registerSuppressionRoutes(router)
  registerInboxRoutes(router)
  registerCampaignRoutes(router)
  return router
}
