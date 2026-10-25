import { Hono } from 'hono'
import type { AppBindings, AppHono } from '../contracts/http'
import { applicationRoutes } from './application-routes'
import { directoryRoutes } from './directory-routes'
import { huntRoutes } from './hunt-routes'
import { outreachRoutes } from './outreach-routes'
import { profileRoutes } from './profile-routes'

// The 10 legacy lead-gen endpoints beyond health and settings (Rust shapes, statuses and error
// texts), the outreach profile and resume, and hunt control.
export function leadsRouter(): AppHono {
  const router = new Hono<AppBindings>()
  directoryRoutes(router)
  outreachRoutes(router)
  applicationRoutes(router)
  huntRoutes(router)
  profileRoutes(router)
  return router
}
