import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { CliError, messageOf, parseCli, requireString, runCli } from '../lib/args.mts'
import { resolveFromCwd } from '../lib/paths.mts'
import { redact } from '../lib/redact.mts'

const USAGE = `Usage: pnpm mail:inbound -- --to <address> --file <message.eml> [--from <address>] [--base <origin>]

Delivers a raw RFC 5322 message to the Worker's email() handler through wrangler dev's
/cdn-cgi/local/email endpoint, the way Email Routing would. --from defaults to the address in the
message's From header and --base to http://localhost:8787. A Message-ID header is added when the file
has none, because the local endpoint requires one. Nothing leaves your machine: forwards are simulated.`

type LocalEmailResult = {
  outcome?: string
  rejectReason?: string
  forwards?: { recipient: string; headers: [string, string][] }[]
}

function headerBlock(raw: string): string {
  const end = raw.search(/\r?\n\r?\n/)
  return end === -1 ? raw : raw.slice(0, end)
}

function headerValue(raw: string, name: string): string | null {
  const prefix = `${name.toLowerCase()}:`
  const line = headerBlock(raw)
    .replace(/\r?\n[ \t]+/g, ' ')
    .split(/\r?\n/)
    .find((candidate) => candidate.toLowerCase().startsWith(prefix))
  return line === undefined ? null : line.slice(prefix.length).trim()
}

function addressIn(value: string): string | null {
  const angle = /<([^<>\s]+@[^<>\s]+)>/.exec(value)
  if (angle !== null) return angle[1]
  return /[^\s<>"',;]+@[^\s<>"',;]+/.exec(value)?.[0] ?? null
}

function maskAddress(address: string): string {
  const at = address.indexOf('@')
  return at < 1 ? '***' : `${address[0]}***${address.slice(at)}`
}

function withMessageId(bytes: Buffer, headers: string): { bytes: Buffer; added: boolean } {
  if (headerValue(headers, 'Message-ID') !== null) return { bytes, added: false }
  const newline = headers.includes('\r\n') ? '\r\n' : '\n'
  const header = Buffer.from(
    `Message-ID: <local-${randomUUID()}@leadsgen.local>${newline}`,
    'latin1',
  )
  return { bytes: Buffer.concat([header, bytes]), added: true }
}

async function main(): Promise<void> {
  const values = parseCli(
    {
      to: { type: 'string' },
      file: { type: 'string' },
      from: { type: 'string' },
      base: { type: 'string' },
    },
    USAGE,
  )
  const to = requireString(values.to, '--to').trim().toLowerCase()
  const file = resolveFromCwd(requireString(values.file, '--file'))
  let raw: Buffer
  try {
    raw = readFileSync(file)
  } catch {
    throw new CliError(`Cannot read ${values.file}.`)
  }
  const headers = headerBlock(raw.toString('latin1'))
  const from = values.from ?? addressIn(headerValue(headers, 'From') ?? '')
  if (from === null) throw new CliError('The message has no From address; pass --from.', 2)
  const message = withMessageId(raw, headers)
  if (message.added) console.log('Added a Message-ID header (the file had none).')

  const url = new URL('/cdn-cgi/local/email', values.base ?? 'http://localhost:8787')
  url.searchParams.set('from', from)
  url.searchParams.set('to', to)
  url.searchParams.set('format', 'json')
  let response: Response
  try {
    response = await fetch(url, { method: 'POST', body: message.bytes })
  } catch (error) {
    throw new CliError(`Cannot reach ${url.origin} (${messageOf(error)}); is pnpm dev running?`)
  }
  const text = await response.text()
  let result: LocalEmailResult
  try {
    result = JSON.parse(text) as LocalEmailResult
  } catch {
    throw new CliError(
      `The local email endpoint answered ${response.status}: ${text.slice(0, 300)}`,
    )
  }

  console.log(`Delivered ${path.basename(file)} to ${to} (from ${from}): outcome ${result.outcome}`)
  for (const forward of result.forwards ?? []) {
    const extra = forward.headers.map(([name, value]) => `${name}: ${value}`).join(', ')
    console.log(`  forwarded to ${maskAddress(forward.recipient)}${extra ? ` with ${extra}` : ''}`)
  }
  if (result.rejectReason !== undefined) console.log(`  rejected: ${result.rejectReason}`)
  if (result.outcome !== 'ok') throw new CliError('The email() handler did not finish cleanly.')
}

await runCli(main, redact)
