import type { Context, Hono } from 'hono'
import type { Deps } from '../deps'
import type { Env } from '../env'
import type { Budget } from '../lib/budget'

export type SessionUser = { id: string; email: string; name: string | null }

export type AppVariables = {
  requestId: string
  clientIp: string | null
  deps: Deps
  budget: Budget
  user: SessionUser | null
  sessionId: string | null
}

export type AppBindings = { Bindings: Env; Variables: AppVariables }
export type AppHono = Hono<AppBindings>
export type AppContext = Context<AppBindings>
