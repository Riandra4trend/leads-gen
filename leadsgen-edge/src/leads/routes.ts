import { Hono } from 'hono'
import type { AppBindings, AppHono } from '../contracts/http'

export function leadsRouter(): AppHono {
  return new Hono<AppBindings>()
}
