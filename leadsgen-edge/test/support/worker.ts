import {
  createExecutionContext,
  createScheduledController,
  waitOnExecutionContext,
} from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import type { DepsOverrides } from '../../src/deps'
import type { Env } from '../../src/env'
import { createWorker } from '../../src/worker'

export const BASE_URL = 'https://sales.weaveward.com'

export const IncomingRequest = Request<unknown, IncomingRequestCfProperties>
export type IncomingRequest = Request<unknown, IncomingRequestCfProperties>

export type TestWorker = {
  handler: ExportedHandler<Env>
  fetch(input: string | Request, init?: RequestInit, workerEnv?: Env): Promise<Response>
  scheduled(scheduledTime: number, workerEnv?: Env): Promise<void>
  email(message: ForwardableEmailMessage, workerEnv?: Env): Promise<void>
}

export function testEnv(overrides: Partial<Env> = {}): Env {
  return { ...env, ...overrides }
}

export function toRequest(input: string | Request, init?: RequestInit): IncomingRequest {
  if (typeof input !== 'string') return input as IncomingRequest
  const url = input.startsWith('http') ? input : `${BASE_URL}${input}`
  return new IncomingRequest(url, init as RequestInit<IncomingRequestCfProperties> | undefined)
}

export function makeWorker(overrides: DepsOverrides = {}): TestWorker {
  const handler = createWorker(overrides)
  return {
    handler,
    fetch: async (input, init, workerEnv = env) => {
      const ctx = createExecutionContext()
      const response = await handler.fetch!(toRequest(input, init), workerEnv, ctx)
      await waitOnExecutionContext(ctx)
      return response
    },
    scheduled: async (scheduledTime, workerEnv = env) => {
      const ctx = createExecutionContext()
      const controller = createScheduledController({ scheduledTime, cron: '* * * * *' })
      await handler.scheduled!(controller, workerEnv, ctx)
      await waitOnExecutionContext(ctx)
    },
    email: async (message, workerEnv = env) => {
      const ctx = createExecutionContext()
      await handler.email!(message, workerEnv, ctx)
      await waitOnExecutionContext(ctx)
    },
  }
}

export type FakeAsset = { body: string; contentType: string; status?: number }

export function fakeAssets(files: Record<string, FakeAsset>, fallback = '/index.html'): Fetcher {
  const respond = (pathname: string): Response => {
    const file = files[pathname] ?? files[fallback]
    if (file === undefined) return new Response('not found', { status: 404 })
    return new Response(file.body, {
      status: file.status ?? 200,
      headers: { 'Content-Type': file.contentType, 'Cache-Control': 'public, max-age=0' },
    })
  }
  return {
    fetch: async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      return respond(url.pathname)
    },
    connect: () => {
      throw new Error('fake assets binding cannot open sockets')
    },
  } as unknown as Fetcher
}

export const SPA_SHELL =
  '<!doctype html><html><head><script type="module" src="/assets/index-abc123.js"></script></head><body><div id="root"></div></body></html>'

export function spaAssets(): Fetcher {
  return fakeAssets({
    '/index.html': { body: SPA_SHELL, contentType: 'text/html; charset=utf-8' },
    '/assets/index-abc123.js': { body: 'console.log(1)', contentType: 'text/javascript' },
    '/favicon.svg': {
      body: '<svg xmlns="http://www.w3.org/2000/svg"/>',
      contentType: 'image/svg+xml',
    },
  })
}
