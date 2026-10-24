import { onTestFinished } from 'vitest'

export type FakeRouteSpec =
  | Response
  | { status?: number; body?: string | Uint8Array; headers?: Record<string, string> }
  | { redirect: string; status?: 301 | 302 | 303 | 307 | 308 }
  | { error: string }
  | { hang: true }
  | { delayMs: number; then: FakeRouteSpec }
  | ((request: Request) => FakeRouteSpec | Promise<FakeRouteSpec>)

export type FakeFetchCall = { url: string; method: string; headers: Record<string, string> }

export type FakeFetch = typeof fetch & {
  calls: FakeFetchCall[]
  unexpected: string[]
  count(url?: string): number
}

function abortError(signal: AbortSignal | null | undefined): unknown {
  return signal?.reason ?? new DOMException('The operation was aborted', 'AbortError')
}

function waitFor(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal))
    const timer = ms === Infinity ? undefined : setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      if (timer !== undefined) clearTimeout(timer)
      reject(abortError(signal))
    })
  })
}

async function respond(
  spec: FakeRouteSpec,
  request: Request,
  signal: AbortSignal | null | undefined,
): Promise<Response> {
  if (spec instanceof Response) return spec.clone()
  if (typeof spec === 'function') return respond(await spec(request), request, signal)
  if ('error' in spec) throw new TypeError(spec.error)
  if ('hang' in spec) {
    await waitFor(Infinity, signal)
    throw abortError(signal)
  }
  if ('delayMs' in spec) {
    await waitFor(spec.delayMs, signal)
    return respond(spec.then, request, signal)
  }
  if ('redirect' in spec) {
    return new Response(null, { status: spec.status ?? 302, headers: { Location: spec.redirect } })
  }
  return new Response(spec.body ?? '', { status: spec.status ?? 200, headers: spec.headers })
}

// Maps exact URLs to scripted responses (an array answers successive calls, repeating the last).
// Any other URL is recorded and fails the test: no test ever reaches the real network.
export function fakeFetch(routes: Record<string, FakeRouteSpec | FakeRouteSpec[]>): FakeFetch {
  const calls: FakeFetchCall[] = []
  const unexpected: string[] = []
  const served = new Map<string, number>()
  let guardRegistered = false

  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init)
    calls.push({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers.entries()),
    })
    const route = routes[request.url]
    if (route === undefined) {
      unexpected.push(request.url)
      if (!guardRegistered) {
        guardRegistered = true
        try {
          onTestFinished(() => {
            if (unexpected.length > 0) throw new Error(`unexpected fetch: ${unexpected.join(', ')}`)
          })
        } catch {
          // Outside a running test: callers inspect `unexpected` themselves.
        }
      }
      throw new TypeError(`fakeFetch: unexpected request to ${request.url}`)
    }
    const index = served.get(request.url) ?? 0
    served.set(request.url, index + 1)
    const spec = Array.isArray(route) ? route[Math.min(index, route.length - 1)] : route
    return respond(spec, request, init?.signal)
  }

  return Object.assign(impl as typeof fetch, {
    calls,
    unexpected,
    count: (url?: string) =>
      url === undefined ? calls.length : calls.filter((call) => call.url === url).length,
  })
}
