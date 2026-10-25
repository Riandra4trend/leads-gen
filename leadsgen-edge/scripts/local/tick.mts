import { CliError, messageOf, parseCli, runCli } from '../lib/args.mts'
import { redact } from '../lib/redact.mts'
import { MINUTE_MS, scheduledMinute } from '../lib/schedule.mts'

const USAGE = `Usage: pnpm tick -- [--base <origin>] [--watch] [--cleanup]

Runs the Worker's cron handler once through wrangler dev's /cdn-cgi/local/scheduled endpoint; local
dev never runs crons by itself. --base defaults to http://localhost:8787.
  --watch    repeat at the start of every minute until Ctrl+C
  --cleanup  use the latest scheduled minute that runs the cleanup steps (minute % 15 == 7)`

const CRON = '* * * * *'
const TICK_TIMEOUT_MS = 120_000

function normalizeBase(raw: string): string {
  try {
    return new URL(raw).origin
  } catch {
    throw new CliError('--base must be an origin such as http://localhost:8787.', 2)
  }
}

async function runTick(base: string, scheduledTime: number): Promise<boolean> {
  const url = new URL('/cdn-cgi/local/scheduled', base)
  url.searchParams.set('cron', CRON)
  url.searchParams.set('time', String(scheduledTime))
  url.searchParams.set('format', 'json')
  const label = new Date(scheduledTime).toISOString()
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(TICK_TIMEOUT_MS) })
    const text = await response.text()
    let outcome = `HTTP ${response.status}`
    try {
      outcome = (JSON.parse(text) as { outcome?: string }).outcome ?? outcome
    } catch {
      // Older endpoints answer with plain text.
    }
    console.log(`${label}  tick ${outcome}`)
    return response.ok
  } catch (error) {
    console.log(`${label}  tick failed (${messageOf(error)}); is pnpm dev running on ${base}?`)
    return false
  }
}

function untilNextMinute(): number {
  return MINUTE_MS - (Date.now() % MINUTE_MS) + 50
}

async function main(): Promise<void> {
  const values = parseCli(
    { base: { type: 'string' }, watch: { type: 'boolean' }, cleanup: { type: 'boolean' } },
    USAGE,
  )
  const base = normalizeBase(values.base ?? 'http://localhost:8787')
  const cleanup = values.cleanup === true
  const ok = await runTick(base, scheduledMinute(Date.now(), cleanup))
  if (!values.watch) {
    if (!ok) throw new CliError('The tick did not succeed; see the wrangler dev output.')
    return
  }
  console.log('Watching: one tick per minute, Ctrl+C to stop.')
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, untilNextMinute()))
    await runTick(base, scheduledMinute(Date.now(), cleanup))
  }
}

await runCli(main, redact)
