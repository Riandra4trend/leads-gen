import { env } from 'cloudflare:workers'
import type { Env } from '../../src/env'
import { insertSession, seedUser, type SeededUser } from '../support/auth'
import { getRequest, jsonRequest } from '../support/requests'
import { makeWorker, toRequest, type TestWorker } from '../support/worker'
import { harness, NOW, type Harness } from './helpers'

export type ApiResult = { status: number; body: Record<string, unknown> | null; headers: Headers }

export type ApiClient = {
  h: Harness
  user: SeededUser
  worker: TestWorker
  get(path: string): Promise<ApiResult>
  send(method: string, path: string, body?: unknown): Promise<ApiResult>
  raw(path: string, init: RequestInit): Promise<Response>
  // The same signed-in user against another env (a wrapped D1, other vars).
  withEnv(workerEnv: Env): ApiClient
}

async function result(response: Response): Promise<ApiResult> {
  const text = await response.text()
  return {
    status: response.status,
    body: text === '' ? null : (JSON.parse(text) as Record<string, unknown>),
    headers: response.headers,
  }
}

function client(
  h: Harness,
  user: SeededUser,
  worker: TestWorker,
  cookie: string,
  workerEnv: Env,
): ApiClient {
  return {
    h,
    user,
    worker,
    get: async (path) =>
      result(await worker.fetch(getRequest(path, { cookie }), undefined, workerEnv)),
    send: async (method, path, body) =>
      result(await worker.fetch(jsonRequest(path, { method, body, cookie }), undefined, workerEnv)),
    raw: (path, init) => {
      const headers = new Headers(init.headers)
      headers.set('cookie', cookie)
      headers.set('sec-fetch-site', 'same-origin')
      return worker.fetch(toRequest(path, { ...init, headers }), undefined, workerEnv)
    },
    withEnv: (other) => client(h, user, worker, cookie, other),
  }
}

// A signed-in client for /api/mail/* with the fixed clock, a scripted fake mailer and fake LeadsInfo.
export async function apiClient(
  options: Parameters<typeof harness>[0] & { workerEnv?: Env } = {},
): Promise<ApiClient> {
  const h = harness(options)
  const user = await seedUser(env.DB, {
    email: 'riandradiva@weaveward.com',
    name: 'Riandra Diva',
    now: NOW,
  })
  const { cookie } = await insertSession(env.DB, user.id, { now: NOW })
  return client(h, user, makeWorker(h.overrides), cookie, options.workerEnv ?? env)
}
