import type { Budget } from '../lib/budget'
import { fetchText } from '../lib/fetcher'
import type { ScrapeDeps } from './contacts'

export const YC_OSS_BASE_URL = 'https://yc-oss.github.io/api'
export const META_URL = `${YC_OSS_BASE_URL}/meta.json`
export const META_MAX_BYTES = 2 * 1024 * 1024
export const BATCH_MAX_BYTES = 4 * 1024 * 1024
export const DIRECTORY_TIMEOUT_MS = 15_000

export function batchUrl(slug: string): string {
  return `${YC_OSS_BASE_URL}/batches/${slug}.json`
}

// The 4xx and 5xx reasons of the http crate (1.5, which reqwest prints), because Workers often
// leave statusText empty; a status without one prints as `<code> <unknown status code>`.
const REASONS: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  402: 'Payment Required',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  406: 'Not Acceptable',
  407: 'Proxy Authentication Required',
  408: 'Request Timeout',
  409: 'Conflict',
  410: 'Gone',
  411: 'Length Required',
  412: 'Precondition Failed',
  413: 'Payload Too Large',
  414: 'URI Too Long',
  415: 'Unsupported Media Type',
  416: 'Range Not Satisfiable',
  417: 'Expectation Failed',
  418: "I'm a teapot",
  421: 'Misdirected Request',
  422: 'Unprocessable Entity',
  423: 'Locked',
  424: 'Failed Dependency',
  425: 'Too Early',
  426: 'Upgrade Required',
  428: 'Precondition Required',
  429: 'Too Many Requests',
  431: 'Request Header Fields Too Large',
  451: 'Unavailable For Legal Reasons',
  500: 'Internal Server Error',
  501: 'Not Implemented',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
  505: 'HTTP Version Not Supported',
  506: 'Variant Also Negotiates',
  507: 'Insufficient Storage',
  508: 'Loop Detected',
  510: 'Not Extended',
  511: 'Network Authentication Required',
}

export type DirectoryFetch =
  { ok: true; text: string; truncated: boolean } | { ok: false; notFound: boolean; message: string }

// Messages match the Rust client (reqwest) without the `startup directory error: ` prefix.
export async function fetchDirectory(
  deps: ScrapeDeps,
  budget: Budget,
  url: string,
  maxBytes: number,
): Promise<DirectoryFetch> {
  const result = await fetchText(url, {
    fetch: deps.fetch,
    budget,
    random: deps.random,
    maxBytes,
    maxRedirects: 2,
    timeoutMs: DIRECTORY_TIMEOUT_MS,
  })
  if (result.ok) return { ok: true, text: result.text, truncated: result.truncated }
  const finalUrl = result.finalUrl ?? url
  if (result.reason === 'status' && result.status === 404) {
    return { ok: false, notFound: true, message: `${url} not found` }
  }
  if (result.reason === 'status' && result.status !== null) {
    const kind = result.status >= 500 ? 'server' : 'client'
    const code = `${result.status} ${REASONS[result.status] ?? '<unknown status code>'}`
    return {
      ok: false,
      notFound: false,
      message: `HTTP status ${kind} error (${code}) for url (${finalUrl})`,
    }
  }
  return { ok: false, notFound: false, message: `cannot reach ${url}: ${result.message}` }
}
