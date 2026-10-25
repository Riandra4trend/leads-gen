import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { CliError, parseCli, runCli } from '../lib/args.mts'
import { MIGRATIONS_DIR, WRANGLER_CONFIG } from '../lib/paths.mts'
import { printPlan, printPlanOnly } from '../lib/plan.mts'
import { canPrompt, promptHidden } from '../lib/prompt.mts'
import { redact } from '../lib/redact.mts'
import {
  isPlaceholder,
  readWranglerSummary,
  writeResourceIds,
  type ResourceSlot,
  type WranglerSummary,
} from '../lib/wrangler-config.mts'
import {
  accountId,
  d1Query,
  parseJsonOutput,
  runWrangler,
  wranglerOrFail,
} from '../lib/wrangler.mts'

const USAGE = `Usage: pnpm cf:bootstrap -- [--apply] [--secrets]

Prints what the first-time Cloudflare setup would do and changes nothing. With --apply it creates the
missing D1 databases and KV namespaces, writes their ids over the all-zero placeholders in
wrangler.jsonc and applies the migrations to the remote leadsgen database. --secrets also prompts
(hidden) for RESEND_API_KEY, INBOUND_FORWARD_TO and RESEND_WEBHOOK_SECRET and stores each one with
wrangler secret put; a blank answer skips that secret. Run --secrets after the first deploy.
Email Routing, DNS and API tokens are never touched.`

// Titles carry the project name: a generic title such as FILES could match another project's namespace
// in the same account, and bootstrap reuses existing resources by name.
const KV_TITLES = { kv: 'leadsgen-files', kvPreview: 'leadsgen-files-preview' } as const
const SECRETS = ['RESEND_API_KEY', 'INBOUND_FORWARD_TO', 'RESEND_WEBHOOK_SECRET'] as const

type SecretName = (typeof SECRETS)[number]
type Database = { uuid: string; name: string }
type Namespace = { id: string; title: string }
type Resource = { slot: ResourceSlot; kind: 'D1 database' | 'KV namespace'; name: string }
type Inventory = { found: Partial<Record<ResourceSlot, string>> }
type Whoami = { loggedIn?: boolean; accounts?: { id: string; name?: string }[] }

function resources(config: WranglerSummary): Resource[] {
  return [
    { slot: 'd1', kind: 'D1 database', name: config.databaseName },
    { slot: 'd1Preview', kind: 'D1 database', name: config.previewDatabaseName },
    { slot: 'kv', kind: 'KV namespace', name: KV_TITLES.kv },
    { slot: 'kvPreview', kind: 'KV namespace', name: KV_TITLES.kvPreview },
  ]
}

function localMigrations(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort()
}

function loginProblem(): string | null {
  const run = runWrangler(['whoami', '--json'])
  if (run.status !== 0) {
    return 'Wrangler is not logged in. Run `pnpm --dir leadsgen-edge exec wrangler login` and try again.'
  }
  const accounts = parseJsonOutput<Whoami>(run.stdout).accounts ?? []
  if (accounts.length > 0 && !accounts.some((account) => account.id === accountId())) {
    return `This Wrangler login cannot reach account ${accountId()}. Log in with the right user or set CLOUDFLARE_ACCOUNT_ID.`
  }
  return null
}

function inventory(config: WranglerSummary): Inventory {
  const databases = parseJsonOutput<Database[]>(wranglerOrFail(['d1', 'list', '--json']).stdout)
  const namespaces = parseJsonOutput<Namespace[]>(
    wranglerOrFail(['kv', 'namespace', 'list']).stdout,
  )
  const found: Partial<Record<ResourceSlot, string>> = {}
  for (const resource of resources(config)) {
    const id =
      resource.kind === 'D1 database'
        ? databases.find((database) => database.name === resource.name)?.uuid
        : namespaces.find((namespace) => namespace.title === resource.name)?.id
    if (id !== undefined) found[resource.slot] = id
  }
  return { found }
}

function checkConsistency(config: WranglerSummary, { found }: Inventory): void {
  for (const resource of resources(config)) {
    const configured = config.ids[resource.slot]
    const existing = found[resource.slot]
    if (!isPlaceholder(resource.slot, configured) && existing !== configured) {
      throw new CliError(
        `wrangler.jsonc names ${resource.kind} ${resource.name} as ${configured}, but the account has ${existing ?? 'none'}. Fix wrangler.jsonc by hand first.`,
      )
    }
  }
}

function pendingMigrations(config: WranglerSummary): string[] {
  const all = localMigrations()
  if (isPlaceholder('d1', config.ids.d1)) return all
  try {
    const applied = new Set(
      d1Query<{ name: string }>(
        { target: 'remote' },
        'SELECT name FROM d1_migrations ORDER BY id',
      ).map((row) => row.name),
    )
    return all.filter((file) => !applied.has(file))
  } catch (error) {
    if (error instanceof CliError && /no such table/i.test(error.message)) return all
    throw error
  }
}

// Without a login the inventory is unknown (null), so the steps say what is checked first.
function resourceSteps(config: WranglerSummary, inventory: Inventory | null): string[] {
  return resources(config).map((resource) => {
    const id = inventory?.found[resource.slot]
    if (id !== undefined) return `Use the existing ${resource.kind} ${resource.name} (${id})`
    const hint = resource.slot === 'd1' ? ' with location hint apac' : ''
    const unless = inventory === null ? ' unless it already exists' : ''
    return `Create ${resource.kind} ${resource.name}${hint}${unless}`
  })
}

function migrationStep(pending: string[] | null): string {
  if (pending === null) return 'Apply the migrations still pending on the remote leadsgen database'
  if (pending.length === 0) return 'No migrations pending on the remote leadsgen database'
  return `Apply ${pending.length} migration(s) to the remote leadsgen database: ${pending.join(', ')}`
}

function createMissing(config: WranglerSummary, { found }: Inventory): void {
  for (const resource of resources(config)) {
    if (found[resource.slot] !== undefined) continue
    const args =
      resource.kind === 'D1 database'
        ? ['d1', 'create', resource.name, ...(resource.slot === 'd1' ? ['--location', 'apac'] : [])]
        : ['kv', 'namespace', 'create', resource.name]
    wranglerOrFail([...args, '--update-config=false'])
    console.log(`Created ${resource.kind} ${resource.name}`)
  }
}

function writeIds(found: Partial<Record<ResourceSlot, string>>): void {
  const original = readFileSync(WRANGLER_CONFIG, 'utf8')
  const { text, changes } = writeResourceIds(original, found)
  if (changes.length === 0) {
    console.log('wrangler.jsonc already holds every id.')
    return
  }
  writeFileSync(WRANGLER_CONFIG, text)
  console.log('Updated wrangler.jsonc:')
  for (const change of changes) {
    console.log(`  line ${change.line}\n    - ${change.before}\n    + ${change.after}`)
  }
  console.log(
    'Next: commit leadsgen-edge/wrangler.jsonc ("chore(edge): add Cloudflare resource ids").',
  )
}

function requireAll(config: WranglerSummary, { found }: Inventory): void {
  const missing = resources(config).filter((resource) => found[resource.slot] === undefined)
  if (missing.length > 0) {
    const names = missing.map((resource) => resource.name).join(', ')
    throw new CliError(
      `Cloudflare does not list ${names} yet. Run the bootstrap again in a minute.`,
    )
  }
}

function secretProblem(name: SecretName, value: string): string | null {
  if (name === 'RESEND_API_KEY' && !value.startsWith('re_')) return 'Resend API keys start with re_'
  if (name === 'INBOUND_FORWARD_TO' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
    return 'expected one email address (a verified Email Routing destination)'
  }
  if (name === 'RESEND_WEBHOOK_SECRET') {
    const entries = value.split(/\s+/)
    if (!entries.every((entry) => entry.startsWith('whsec_') && entry.length > 6)) {
      return 'expected one or more whsec_... values separated by spaces'
    }
  }
  return null
}

async function storeSecrets(): Promise<void> {
  if (!canPrompt()) {
    throw new CliError(
      '--secrets needs an interactive terminal: values are never read from arguments or files.',
    )
  }
  for (const name of SECRETS) {
    const value = (await promptHidden(`${name} (input hidden, blank skips): `)).trim()
    if (value === '') {
      console.log(`Skipped ${name}`)
      continue
    }
    const problem = secretProblem(name, value)
    if (problem !== null) {
      console.log(`Skipped ${name}: ${problem}`)
      continue
    }
    wranglerOrFail(['secret', 'put', name], { input: value })
    console.log(`Stored ${name}`)
  }
}

async function main(): Promise<void> {
  const values = parseCli({ apply: { type: 'boolean' }, secrets: { type: 'boolean' } }, USAGE)
  const config = readWranglerSummary(readFileSync(WRANGLER_CONFIG, 'utf8'))
  if (config.hasAddressesKey) {
    throw new CliError(
      'wrangler.jsonc has an addresses key. Remove it: Email Routing stays in the dashboard.',
    )
  }

  console.log(`Cloudflare bootstrap for Worker ${config.workerName}`)
  console.log(`Account: ${accountId()} (CLOUDFLARE_ACCOUNT_ID overrides it)`)
  console.log('wrangler.jsonc ids:')
  for (const resource of resources(config)) {
    const id = config.ids[resource.slot]
    const state = isPlaceholder(resource.slot, id) ? 'placeholder' : id
    console.log(`  ${resource.kind} ${resource.name}: ${state}`)
  }
  console.log(`Local migrations: ${localMigrations().join(', ')}`)
  console.log('Checking Cloudflare with your Wrangler login (read-only)...')

  const problem = loginProblem()
  const before = problem === null ? inventory(config) : null
  if (before !== null) checkConsistency(config, before)
  const pending =
    before !== null || isPlaceholder('d1', config.ids.d1) ? pendingMigrations(config) : null
  const steps = [
    ...resourceSteps(config, before),
    'Write the new ids over the all-zero placeholders in wrangler.jsonc (comments kept)',
    migrationStep(pending),
  ]
  if (values.secrets) {
    steps.push(
      `Prompt for ${SECRETS.join(', ')} and store each with wrangler secret put (the Worker must be deployed)`,
    )
  }
  printPlan('\nSteps:', steps)
  console.log('Never touched: Email Routing, DNS records and API tokens.')
  if (problem !== null || before === null || pending === null) {
    throw new CliError(problem ?? 'Cannot check Cloudflare.')
  }
  if (!values.apply) {
    printPlanOnly()
    return
  }

  createMissing(config, before)
  const after = inventory(config)
  requireAll(config, after)
  writeIds(after.found)
  if (pending.length > 0 || isPlaceholder('d1', config.ids.d1)) {
    const migrate = runWrangler(['d1', 'migrations', 'apply', config.databaseName, '--remote'], {
      interactive: true,
    })
    if (migrate.status !== 0)
      throw new CliError('Applying the remote migrations failed (see above).')
  }
  if (values.secrets) await storeSecrets()
  console.log('Bootstrap finished.')
}

await runCli(main, redact)
