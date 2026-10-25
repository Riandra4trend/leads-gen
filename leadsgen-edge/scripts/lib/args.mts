import { parseArgs, type ParseArgsOptionsConfig } from 'node:util'

export type Target = 'local' | 'remote'

export class CliError extends Error {
  readonly exitCode: number

  constructor(message: string, exitCode = 1) {
    super(message)
    this.exitCode = exitCode
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

// pnpm forwards the `--` that separates script arguments, so it is dropped before parsing.
export function cliArgs(argv: readonly string[] = process.argv.slice(2)): string[] {
  return argv[0] === '--' ? argv.slice(1) : [...argv]
}

export function parseCli<const T extends ParseArgsOptionsConfig>(options: T, usage: string) {
  const args = cliArgs()
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage)
    process.exit(0)
  }
  try {
    return parseArgs({ args, options, strict: true, allowPositionals: false }).values
  } catch (error) {
    // A stray positional could be a secret typed in the wrong place, so its value is not echoed.
    const positional = (error as { code?: string }).code === 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL'
    const message = positional
      ? 'Unexpected argument: every value needs its --flag.'
      : messageOf(error)
    throw new CliError(`${message}\n\n${usage}`, 2)
  }
}

export function requireTarget(values: { local?: boolean; remote?: boolean }): Target {
  if (values.local === values.remote) {
    throw new CliError('Pass exactly one of --local or --remote.', 2)
  }
  return values.local ? 'local' : 'remote'
}

export function requireString(value: string | undefined, flag: string): string {
  if (value === undefined || value.trim() === '') throw new CliError(`${flag} is required.`, 2)
  return value
}

export async function runCli(main: () => Promise<void>, redact: (text: string) => string) {
  try {
    await main()
  } catch (error) {
    console.error(redact(messageOf(error)))
    process.exitCode = error instanceof CliError ? error.exitCode : 1
  }
}
