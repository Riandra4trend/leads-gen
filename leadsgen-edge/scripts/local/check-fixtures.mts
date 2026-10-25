import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { CliError, parseCli, runCli } from '../lib/args.mts'
import { EDGE_ROOT, REPO_ROOT, fromRepoRoot } from '../lib/paths.mts'
import { redact } from '../lib/redact.mts'

const USAGE = `Usage: pnpm check:fixtures

Checks that the fixture copies used by the edge tests equal their originals: every file in
test/fixtures/leads that has a namesake in leadsgen-infra/tests/fixtures, and
test/fixtures/scripts/leadsgen.example.toml against the repository's leadsgen.example.toml.
Text files are compared by the SHA-256 of their LF form, which is what git stores (.gitattributes).`

type Comparison = { copy: string; original: string; required: boolean }

const COPY_DIRECTORIES = [
  {
    copies: path.join(EDGE_ROOT, 'test', 'fixtures', 'leads'),
    originals: path.join(REPO_ROOT, 'leadsgen-infra', 'tests', 'fixtures'),
  },
]
const REQUIRED_COPIES: readonly Comparison[] = [
  {
    copy: path.join(EDGE_ROOT, 'test', 'fixtures', 'scripts', 'leadsgen.example.toml'),
    original: path.join(REPO_ROOT, 'leadsgen.example.toml'),
    required: true,
  },
]
const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.ico', '.woff2', '.pdf'])

function filesUnder(directory: string): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
}

// A Windows checkout made before .gitattributes existed may still hold CRLF copies; git stores LF.
function canonicalSha256(file: string): string {
  const bytes = readFileSync(file)
  const content = BINARY_EXTENSIONS.has(path.extname(file).toLowerCase())
    ? bytes
    : Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1')
  return createHash('sha256').update(content).digest('hex')
}

function comparisons(): { pairs: Comparison[]; notCopies: string[] } {
  const pairs: Comparison[] = [...REQUIRED_COPIES]
  const notCopies: string[] = []
  for (const { copies, originals } of COPY_DIRECTORIES) {
    for (const copy of filesUnder(copies)) {
      const original = path.join(originals, path.relative(copies, copy))
      if (existsSync(original)) pairs.push({ copy, original, required: false })
      else notCopies.push(copy)
    }
  }
  return { pairs, notCopies }
}

async function main(): Promise<void> {
  parseCli({}, USAGE)
  const { pairs, notCopies } = comparisons()
  let problems = 0
  console.log('Fixture copies (SHA-256 of the LF form):')
  for (const pair of pairs) {
    const label = `${fromRepoRoot(pair.copy)} = ${fromRepoRoot(pair.original)}`
    if (!existsSync(pair.copy) || !existsSync(pair.original)) {
      problems++
      console.log(`  MISSING  ${label}`)
      continue
    }
    const copyHash = canonicalSha256(pair.copy)
    const originalHash = canonicalSha256(pair.original)
    if (copyHash === originalHash) {
      console.log(`  OK       ${label} (${copyHash.slice(0, 12)})`)
    } else {
      problems++
      console.log(
        `  DIFF     ${label} (copy ${copyHash.slice(0, 12)}, original ${originalHash.slice(0, 12)})`,
      )
    }
  }
  for (const file of notCopies) {
    console.log(`  SKIP     ${fromRepoRoot(file)} (no original with that name)`)
  }
  for (const { copies } of COPY_DIRECTORIES) {
    if (filesUnder(copies).length === 0) console.log(`  (no copies in ${fromRepoRoot(copies)} yet)`)
  }
  if (problems > 0) {
    throw new CliError(
      `${problems} fixture copy problem(s). Copy the original again, byte for byte.`,
    )
  }
  console.log(`${pairs.length} fixture copies match their originals.`)
}

await runCli(main, redact)
