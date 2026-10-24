import type { Budget } from './budget'

export type FetchTextResult =
  | {
      ok: true
      status: number
      finalUrl: string
      contentType: string | null
      text: string
      truncated: boolean
    }
  | {
      ok: false
      reason: 'budget' | 'timeout' | 'network' | 'status' | 'redirect_limit' | 'blocked_url'
      status: number | null
      finalUrl: string | null
      message: string
    }

export type FetchTextOptions = {
  fetch: typeof fetch
  budget: Budget
  random: () => number
  accept?: string
  maxBytes: number
  maxRedirects: number
  timeoutMs: number
}

export const USER_AGENTS: readonly string[] = [
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15',
  'Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:131.0) Gecko/20100101 Firefox/131.0',
]

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

const PRIVATE_IPV4: readonly [number, number][] = [
  [0x00000000, 8],
  [0x0a000000, 8],
  [0x64400000, 10],
  [0x7f000000, 8],
  [0xa9fe0000, 16],
  [0xac100000, 12],
  [0xc0a80000, 16],
]

function parseIpv4(host: string): number | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null
  const octets = match.slice(1).map(Number)
  if (octets.some((octet) => octet > 255)) return null
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0
}

function isPrivateIpv4(address: number): boolean {
  return PRIVATE_IPV4.some(([network, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    return (address & mask) >>> 0 === network
  })
}

export function parseIpv6(host: string): number[] | null {
  let text = host.toLowerCase()
  const groupsFromV4: number[] = []
  const v4Match = /^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text)
  if (v4Match) {
    const v4 = parseIpv4(v4Match[2])
    if (v4 === null) return null
    groupsFromV4.push(v4 >>> 16, v4 & 0xffff)
    text = v4Match[1].endsWith('::') ? v4Match[1] : v4Match[1].slice(0, -1)
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parse = (part: string) => (part === '' ? [] : part.split(':'))
  const head = parse(halves[0])
  const tail = halves.length === 2 ? parse(halves[1]) : []
  const explicit = head.length + tail.length + groupsFromV4.length
  if (halves.length === 1 && explicit !== 8) return null
  if (halves.length === 2 && explicit > 7) return null
  const fill = new Array<string>(8 - explicit).fill('0')
  const groups = [...head, ...(halves.length === 2 ? fill : []), ...tail]
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
  return [...groups.map((group) => parseInt(group, 16)), ...groupsFromV4]
}

function isPrivateIpv6(groups: number[]): boolean {
  const [first] = groups
  const allZeroUntil = (index: number) => groups.slice(0, index).every((group) => group === 0)
  if (allZeroUntil(8)) return true
  if (allZeroUntil(7) && groups[7] === 1) return true
  if ((first & 0xfe00) === 0xfc00) return true
  if ((first & 0xffc0) === 0xfe80) return true
  if (allZeroUntil(5) && groups[5] === 0xffff) {
    return isPrivateIpv4(((groups[6] << 16) | groups[7]) >>> 0)
  }
  return false
}

export function isPublicHttpUrl(url: URL): boolean {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false
  if (url.username !== '' || url.password !== '') return false
  if (url.port !== '' && url.port !== '80' && url.port !== '443') return false
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (host === '' || host === 'localhost') return false
  if (host.endsWith('.localhost') || host.endsWith('.local')) return false
  if (host.startsWith('[') && host.endsWith(']')) {
    const groups = parseIpv6(host.slice(1, -1))
    return groups !== null && !isPrivateIpv6(groups)
  }
  const ipv4 = parseIpv4(host)
  return ipv4 === null || !isPrivateIpv4(ipv4)
}

function charsetOf(contentType: string | null): string {
  const match = /charset\s*=\s*"?([^";\s]+)"?/i.exec(contentType ?? '')
  return match ? match[1] : 'utf-8'
}

function decoderFor(contentType: string | null): TextDecoder {
  try {
    return new TextDecoder(charsetOf(contentType), { fatal: false, ignoreBOM: false })
  } catch {
    return new TextDecoder('utf-8', { fatal: false, ignoreBOM: false })
  }
}

async function readCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (body === null) return { bytes: new Uint8Array(), truncated: false }
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const room = maxBytes - total
    if (value.byteLength > room) {
      chunks.push(value.subarray(0, room))
      total += room
      truncated = true
      await reader.cancel()
      break
    }
    chunks.push(value)
    total += value.byteLength
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes, truncated }
}

function failure(
  reason: Extract<FetchTextResult, { ok: false }>['reason'],
  message: string,
  status: number | null = null,
  finalUrl: string | null = null,
): FetchTextResult {
  return { ok: false, reason, status, finalUrl, message }
}

function isTimeout(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
}

export async function fetchText(url: string, options: FetchTextOptions): Promise<FetchTextResult> {
  let current: URL
  try {
    current = new URL(url)
  } catch {
    return failure('blocked_url', `invalid URL: ${url}`)
  }
  const signal = AbortSignal.timeout(options.timeoutMs)
  const agentIndex = Math.min(
    USER_AGENTS.length - 1,
    Math.floor(options.random() * USER_AGENTS.length),
  )
  const headers: Record<string, string> = { 'User-Agent': USER_AGENTS[agentIndex] }
  if (options.accept !== undefined) headers.Accept = options.accept
  const visited = new Set<string>()
  let redirects = 0

  for (;;) {
    if (!isPublicHttpUrl(current)) {
      return failure('blocked_url', `refusing to fetch ${current.href}`, null, current.href)
    }
    if (visited.has(current.href)) {
      return failure('redirect_limit', `redirect loop at ${current.href}`, null, current.href)
    }
    visited.add(current.href)
    if (!options.budget.take('fetches')) {
      return failure('budget', 'subrequest budget exhausted', null, current.href)
    }

    let response: Response
    try {
      response = await options.fetch(current.href, { redirect: 'manual', headers, signal })
    } catch (error) {
      if (isTimeout(error, signal)) {
        return failure('timeout', `timed out after ${options.timeoutMs} ms`, null, current.href)
      }
      const message = error instanceof Error ? error.message : String(error)
      return failure('network', message, null, current.href)
    }

    const location = response.headers.get('Location')
    if (REDIRECT_STATUSES.has(response.status) && location !== null) {
      await response.body?.cancel()
      if (redirects >= options.maxRedirects) {
        return failure('redirect_limit', 'too many redirects', response.status, current.href)
      }
      redirects += 1
      try {
        current = new URL(location, current)
      } catch {
        return failure('blocked_url', `invalid redirect target: ${location}`, null, current.href)
      }
      continue
    }

    if (response.status < 200 || response.status > 299) {
      await response.body?.cancel()
      return failure(
        'status',
        `HTTP status ${response.status} for url (${current.href})`,
        response.status,
        current.href,
      )
    }

    const contentType = response.headers.get('Content-Type')
    try {
      const { bytes, truncated } = await readCapped(response.body, options.maxBytes)
      return {
        ok: true,
        status: response.status,
        finalUrl: current.href,
        contentType,
        text: decoderFor(contentType).decode(bytes),
        truncated,
      }
    } catch (error) {
      if (isTimeout(error, signal)) {
        return failure('timeout', `timed out after ${options.timeoutMs} ms`, null, current.href)
      }
      const message = error instanceof Error ? error.message : String(error)
      return failure('network', message, response.status, current.href)
    }
  }
}
