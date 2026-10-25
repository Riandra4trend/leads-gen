import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliError, type Target } from './args.mts'
import { EDGE_ROOT, resolveFromCwd } from './paths.mts'
import { redact } from './redact.mts'

export const WRANGLER_BIN = path.join(EDGE_ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
export const DATABASE_NAME = 'leadsgen'
export const KV_BINDING = 'FILES'
// The team's Cloudflare account (an identifier, not a secret). Pinning it keeps a multi-account login
// from creating or changing resources in the wrong account; CLOUDFLARE_ACCOUNT_ID overrides it.
export const DEFAULT_ACCOUNT_ID = '0d7029cdc2d7265d3942b468cbf903ab'

export type D1Target = { target: Target; persistTo?: string }
export type WranglerRun = { status: number; stdout: string; stderr: string }
export type RunOptions = { input?: string; interactive?: boolean }

export function accountId(): string {
  return process.env.CLOUDFLARE_ACCOUNT_ID?.trim() || DEFAULT_ACCOUNT_ID
}

export function runWrangler(args: readonly string[], options: RunOptions = {}): WranglerRun {
  const result = spawnSync(process.execPath, [WRANGLER_BIN, ...args], {
    cwd: EDGE_ROOT,
    env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId() },
    encoding: 'utf8',
    input: options.interactive ? undefined : (options.input ?? ''),
    stdio: options.interactive ? 'inherit' : 'pipe',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
  if (result.error) throw result.error
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function lastLines(text: string, count: number): string {
  return text.trim().split(/\r?\n/).slice(-count).join('\n')
}

function failureText(run: WranglerRun): string {
  try {
    const parsed = JSON.parse(run.stdout) as { error?: { text?: string } }
    if (parsed.error?.text) return parsed.error.text
  } catch {
    // Not a JSON error: fall back to the tail of the output.
  }
  return lastLines(`${run.stdout}\n${run.stderr}`, 12)
}

export function wranglerOrFail(args: readonly string[], options: RunOptions = {}): WranglerRun {
  const run = runWrangler(args, options)
  if (run.status !== 0) {
    const shown = args.slice(0, 3).join(' ')
    throw new CliError(
      `wrangler ${shown} failed (exit ${run.status}):\n${redact(failureText(run))}`,
    )
  }
  return run
}

// The JSON normally fills stdout, but a stray log line such as "[wrangler:info] ..." may come first,
// so every line that opens with a bracket or brace is tried as the start.
export function parseJsonOutput<T>(stdout: string): T {
  for (const match of stdout.matchAll(/^[[{]/gm)) {
    try {
      return JSON.parse(stdout.slice(match.index)) as T
    } catch {
      // Not the start of the JSON document; try the next candidate.
    }
  }
  throw new CliError('Wrangler printed no JSON.')
}

export function targetArgs(where: D1Target): string[] {
  const args = [where.target === 'local' ? '--local' : '--remote']
  if (where.persistTo !== undefined) args.push('--persist-to', where.persistTo)
  return args
}

// Miniflare stores D1 under <dir>/v3/d1/<object>/<64-character hash>.sqlite, which breaks once the
// full path passes Windows' 260-character limit (long paths are off by default).
const PERSIST_PATH_WARNING_LENGTH = 140

export function d1Target(target: Target, persistTo: string | undefined): D1Target {
  if (persistTo === undefined) return { target }
  if (target !== 'local') throw new CliError('--persist-to only works with --local.', 2)
  const resolved = resolveFromCwd(persistTo)
  if (process.platform === 'win32' && resolved.length > PERSIST_PATH_WARNING_LENGTH) {
    console.warn(
      'Warning: --persist-to is a long path; Windows may fail to open the local database.',
    )
  }
  return { target, persistTo: resolved }
}

export function describeTarget(where: D1Target): string {
  const base = `${where.target} D1 ${DATABASE_NAME}`
  return where.persistTo === undefined ? base : `${base} (state in ${where.persistTo})`
}

export function withTempFile<T>(name: string, content: string, use: (file: string) => T): T {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'leadsgen-'))
  const file = path.join(directory, name)
  try {
    writeFileSync(file, content, { mode: 0o600 })
    return use(file)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

export function d1Query<Row>(where: D1Target, sql: string): Row[] {
  const run = wranglerOrFail([
    'd1',
    'execute',
    DATABASE_NAME,
    ...targetArgs(where),
    '--json',
    '--command',
    sql,
  ])
  const results = parseJsonOutput<{ results?: Row[] }[]>(run.stdout)
  return results[0]?.results ?? []
}

// Statements travel in a private temporary file, never on the command line: they can carry a password
// hash. Wrangler runs a file as one batch, so the statements commit together or not at all.
export function d1ExecuteStatements(where: D1Target, statements: readonly string[]): void {
  withTempFile('statements.sql', `${statements.join(';\n')};\n`, (file) => {
    wranglerOrFail([
      'd1',
      'execute',
      DATABASE_NAME,
      ...targetArgs(where),
      '--file',
      file,
      '--yes',
      '--json',
    ])
  })
}
