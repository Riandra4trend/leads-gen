import { hashPassword, newPasswordProblem } from '../../src/auth/password.ts'
import { isEmailAddress } from '../../src/lib/email-address.ts'
import { CliError, parseCli, requireString, requireTarget, runCli } from '../lib/args.mts'
import { newId } from '../lib/ids.mts'
import { printPlan, printPlanOnly } from '../lib/plan.mts'
import { canPrompt, promptHidden } from '../lib/prompt.mts'
import { redact } from '../lib/redact.mts'
import {
  seedUserStatements,
  userStateQuery,
  type SeedMode,
  type UserState,
} from '../lib/user-sql.mts'
import {
  d1ExecuteStatements,
  d1Query,
  d1Target,
  describeTarget,
  type D1Target,
} from '../lib/wrangler.mts'

const USAGE = `Usage: pnpm seed:user -- --email <address> [--name "<display name>"] (--local | --remote)
         [--reset-password | --disable] [--persist-to <dir>] [--apply]

Creates a user (default), resets a password and revokes sessions (--reset-password), or disables a
user and revokes sessions (--disable). Without --apply it prints the plan and changes nothing.

The password comes from LEADSGEN_SEED_PASSWORD when it is set, otherwise from a hidden prompt that
asks twice. It is never read from the command line. --name is used only when the user is created.`

const PASSWORD_ENV = 'LEADSGEN_SEED_PASSWORD'
const EMAIL_SHAPE = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/
const NAME_MAX = 120

type ReadableState = {
  exists: boolean
  disabled: boolean
  sessions: number
  changedAt: number | null
}

function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase()
  if (email.length > 254 || !EMAIL_SHAPE.test(email) || !isEmailAddress(email)) {
    throw new CliError('--email must be a plain email address such as name@weaveward.com.', 2)
  }
  return email
}

function normalizeName(raw: string | undefined): string | null {
  const name = raw?.trim() ?? ''
  if (name === '') return null
  if (name.length > NAME_MAX || /\p{Cc}/u.test(name)) {
    throw new CliError(
      `--name must be at most ${NAME_MAX} characters without control characters.`,
      2,
    )
  }
  return name
}

function seedMode(values: { 'reset-password'?: boolean; disable?: boolean }): SeedMode {
  if (values['reset-password'] && values.disable) {
    throw new CliError('Pass at most one of --reset-password or --disable.', 2)
  }
  if (values.disable) return 'disable'
  return values['reset-password'] ? 'reset-password' : 'create'
}

function planLine(mode: SeedMode, email: string, where: D1Target): string {
  const target = describeTarget(where)
  if (mode === 'disable') return `Would disable ${email} and revoke their sessions on ${target}`
  if (mode === 'reset-password') {
    return `Would reset the password of ${email} (creating the user if missing) and revoke their sessions on ${target}`
  }
  return `Would create user ${email} on ${target}`
}

function readState(where: D1Target, email: string): ReadableState {
  const [row] = d1Query<UserState>(where, userStateQuery(email))
  return {
    exists: (row?.user_count ?? 0) > 0,
    disabled: row?.disabled === 1,
    sessions: row?.session_count ?? 0,
    changedAt: row?.password_changed_at ?? null,
  }
}

async function promptPasswordTwice(email: string): Promise<string> {
  if (!canPrompt()) {
    throw new CliError(
      `No terminal for the hidden prompt. Set ${PASSWORD_ENV} instead (see leadsgen-edge/README.md).`,
    )
  }
  const first = await promptHidden(`Password for ${email}: `)
  const second = await promptHidden('Repeat the password: ')
  if (first !== second) throw new CliError('The two passwords do not match. Nothing was changed.')
  return first
}

async function readPassword(email: string, fromEnv: string | undefined): Promise<string> {
  const password =
    fromEnv !== undefined && fromEnv !== '' ? fromEnv : await promptPasswordTwice(email)
  const problem = newPasswordProblem(password, email)
  if (problem !== null) throw new CliError(`The password ${problem}. Nothing was changed.`)
  return password
}

function outcome(mode: SeedMode, before: ReadableState): string {
  if (mode === 'disable') return `disabled; sessions revoked: ${before.sessions}`
  if (mode === 'reset-password' && before.exists) {
    return `password reset; sessions revoked: ${before.sessions}`
  }
  return 'created'
}

async function main(): Promise<void> {
  // Taken out of the environment first, so no Wrangler child process ever inherits it.
  const passwordFromEnv = process.env[PASSWORD_ENV]
  delete process.env[PASSWORD_ENV]

  const values = parseCli(
    {
      email: { type: 'string' },
      name: { type: 'string' },
      local: { type: 'boolean' },
      remote: { type: 'boolean' },
      'reset-password': { type: 'boolean' },
      disable: { type: 'boolean' },
      'persist-to': { type: 'string' },
      apply: { type: 'boolean' },
    },
    USAGE,
  )
  const email = normalizeEmail(requireString(values.email, '--email'))
  const name = normalizeName(values.name)
  const mode = seedMode(values)
  if (mode === 'disable' && name !== null) {
    throw new CliError('--name cannot be combined with --disable.', 2)
  }
  const where = d1Target(requireTarget(values), values['persist-to'])

  printPlan(values.apply ? 'Seed user (applying)' : 'Seed user', [planLine(mode, email, where)])
  if (!values.apply) {
    printPlanOnly()
    return
  }

  const before = readState(where, email)
  if (mode === 'create' && before.exists) {
    console.log(`Seeded ${email} (exists, use --reset-password)`)
    return
  }
  if (mode === 'disable' && !before.exists) {
    throw new CliError(`No user ${email} on ${describeTarget(where)}. Nothing was changed.`)
  }

  const passwordHash =
    mode === 'disable' ? null : await hashPassword(await readPassword(email, passwordFromEnv))
  const now = Date.now()
  d1ExecuteStatements(
    where,
    seedUserStatements({ mode, email, name, userId: newId('usr', now), passwordHash, now }),
  )

  const after = readState(where, email)
  const applied = mode === 'disable' ? after.disabled : after.exists && after.changedAt === now
  if (!applied) {
    throw new CliError(`The change to ${email} did not apply; run the command again to check.`)
  }
  console.log(`Seeded ${email} (${outcome(mode, before)})`)
}

await runCli(main, redact)
