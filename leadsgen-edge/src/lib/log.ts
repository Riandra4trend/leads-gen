export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type LogFields = Record<string, unknown>

export type Logger = {
  debug(event: string, fields?: LogFields): void
  info(event: string, fields?: LogFields): void
  warn(event: string, fields?: LogFields): void
  error(event: string, fields?: LogFields): void
  child(base: LogFields): Logger
}

const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const SECRET_KEY = /password|token|secret|authorization|cookie|api_key/i
const ADDRESS_KEY =
  /^(email|emails|to|cc|bcc|from|recipient|recipients|address|addresses)$|_(email|address)$/i
const MAX_DEPTH = 4

export function maskAddress(value: string): string {
  const at = value.lastIndexOf('@')
  return at === -1 ? value : value.slice(at)
}

function sanitize(key: string, value: unknown, depth: number): unknown {
  if (SECRET_KEY.test(key)) return '[redacted]'
  if (ADDRESS_KEY.test(key)) {
    if (typeof value === 'string') return maskAddress(value)
    if (Array.isArray(value)) {
      return value.map((item) => (typeof item === 'string' ? maskAddress(item) : item))
    }
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message, stack: value.stack }
  }
  if (value !== null && typeof value === 'object' && depth < MAX_DEPTH) {
    if (Array.isArray(value)) return value.map((item) => sanitize('', item, depth + 1))
    const out: LogFields = {}
    for (const [k, v] of Object.entries(value)) out[k] = sanitize(k, v, depth + 1)
    return out
  }
  return value
}

export function createLogger(level: LogLevel, base: LogFields = {}): Logger {
  const threshold = RANK[level]
  const write = (lineLevel: LogLevel, event: string, fields?: LogFields) => {
    if (RANK[lineLevel] < threshold) return
    const line: LogFields = { ts: new Date().toISOString(), level: lineLevel, event }
    for (const [k, v] of Object.entries({ ...base, ...fields })) line[k] = sanitize(k, v, 0)
    console.log(JSON.stringify(line))
  }
  return {
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
    child: (extra) => createLogger(level, { ...base, ...extra }),
  }
}
