import { buildApp } from './app'
import { createDeps, type DepsOverrides } from './deps'
import type { Env } from './env'
import { handleInboundEmail } from './inbound/handler'
import { runTick } from './scheduler/tick'

export function createWorker(overrides: DepsOverrides = {}): ExportedHandler<Env> {
  const app = buildApp(overrides)
  return {
    fetch: (request, env, ctx) => app.fetch(request, env, ctx),
    scheduled: async (controller, env, ctx) => {
      await runTick(controller, createDeps(env, overrides), ctx)
    },
    email: async (message, env, ctx) => {
      await handleInboundEmail(message, createDeps(env, overrides), ctx)
    },
  }
}
