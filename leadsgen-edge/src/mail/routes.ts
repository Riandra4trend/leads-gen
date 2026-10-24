import { Hono } from 'hono'
import type { AppBindings, AppHono } from '../contracts/http'

export function mailRouter(): AppHono {
  return new Hono<AppBindings>()
}
