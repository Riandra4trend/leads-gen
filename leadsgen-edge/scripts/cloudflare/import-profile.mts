import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { CliError, parseCli, requireString, requireTarget, runCli } from '../lib/args.mts'
import { newId, utcDay } from '../lib/ids.mts'
import { WRANGLER_CONFIG, resolveFromCwd } from '../lib/paths.mts'
import { printPlan, printPlanOnly } from '../lib/plan.mts'
import { profileFromToml, senderProblem, type ProfileImport } from '../lib/profile-mapping.ts'
import { profileImportStatements, resumeKvKey, type ResumeRow } from '../lib/profile-sql.mts'
import { redact } from '../lib/redact.mts'
import { readWranglerSummary } from '../lib/wrangler-config.mts'
import {
  KV_BINDING,
  d1ExecuteStatements,
  d1Target,
  describeTarget,
  targetArgs,
  withTempFile,
  wranglerOrFail,
  type D1Target,
} from '../lib/wrangler.mts'

const USAGE = `Usage: pnpm import:profile -- --config <path to leadsgen.toml> (--local | --remote)
         [--resume <path> | --no-resume] [--persist-to <dir>] [--apply]

Imports the outreach profile from leadsgen.toml: [email].from and from_name, [applicant] (with the
resume at resume_path, resolved next to the TOML file), [template] and [outreach]. [email].api_token,
provider and cloudflare_account_id are never read. Without --apply it prints the plan and changes
nothing. --resume <path> uses another file; --no-resume keeps the stored resume as it is.`

const RESUME_MAX_BYTES = 5 * 1024 * 1024
const RESUME_TYPES: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
}

type Resume = { filename: string; contentType: string; bytes: Buffer }

function readConfigFile(configPath: string): string {
  try {
    return readFileSync(configPath, 'utf8')
  } catch {
    throw new CliError('Cannot read the --config file. Check the path and try again.')
  }
}

function loadResume(resumePath: string, source: string): Resume {
  let size: number
  try {
    size = statSync(resumePath).size
  } catch {
    throw new CliError(
      `The resume from ${source} was not found. Pass --resume <path> or --no-resume.`,
    )
  }
  const filename = path.basename(resumePath)
  const extension = path.extname(filename).slice(1).toLowerCase()
  const contentType = RESUME_TYPES[extension]
  if (contentType === undefined)
    throw new CliError('The resume must be a .pdf, .doc, .docx or .txt file.')
  if (size === 0 || size > RESUME_MAX_BYTES)
    throw new CliError('The resume must be 1 byte to 5 MiB.')
  if (filename.length > 255)
    throw new CliError('The resume file name must be at most 255 characters.')
  const bytes = readFileSync(resumePath)
  if (extension === 'pdf' && bytes.subarray(0, 4).toString('latin1') !== '%PDF') {
    throw new CliError('The resume has a .pdf name but is not a PDF file.')
  }
  return { filename, contentType, bytes }
}

function chooseResume(
  values: { resume?: string; 'no-resume'?: boolean },
  configPath: string,
  resumePath: string | null,
): Resume | null {
  if (values.resume !== undefined && values['no-resume']) {
    throw new CliError('Pass at most one of --resume or --no-resume.', 2)
  }
  if (values['no-resume']) return null
  if (values.resume !== undefined) return loadResume(resolveFromCwd(values.resume), '--resume')
  if (resumePath === null) return null
  return loadResume(path.resolve(path.dirname(configPath), resumePath), '[applicant].resume_path')
}

// Without a new resume the statements leave resume_attachment_id alone, so the stored one stays.
function summary({ profile }: ProfileImport, resume: Resume | null): string {
  const resumeText =
    resume === null
      ? 'resume unchanged'
      : `resume ${resume.filename} (${Math.max(1, Math.round(resume.bytes.length / 1024))} KB)`
  return [
    `${profile.applicant.highlights.length} highlights`,
    `subject ${profile.template.subject.length} chars`,
    `body ${profile.template.body.length} chars`,
    `daily_limit ${profile.outreach.daily_limit}`,
    `sender ${profile.sender.address}`,
    resumeText,
  ].join(', ')
}

function putResume(where: D1Target, row: ResumeRow, bytes: Buffer): void {
  const metadata = JSON.stringify({
    filename: row.filename,
    content_type: row.contentType,
    size_bytes: row.sizeBytes,
  })
  withTempFile('resume.b64', bytes.toString('base64'), (file) => {
    wranglerOrFail([
      'kv',
      'key',
      'put',
      resumeKvKey(row.id),
      '--binding',
      KV_BINDING,
      '--path',
      file,
      '--metadata',
      metadata,
      ...targetArgs(where),
    ])
  })
}

async function main(): Promise<void> {
  const values = parseCli(
    {
      config: { type: 'string' },
      local: { type: 'boolean' },
      remote: { type: 'boolean' },
      resume: { type: 'string' },
      'no-resume': { type: 'boolean' },
      'persist-to': { type: 'string' },
      apply: { type: 'boolean' },
    },
    USAGE,
  )
  const configPath = resolveFromCwd(requireString(values.config, '--config'))
  const where = d1Target(requireTarget(values), values['persist-to'])

  const mapped = profileFromToml(readConfigFile(configPath))
  if (!mapped.ok) {
    throw new CliError(
      ['The --config file has problems (field paths only):', ...mapped.errors].join('\n  - '),
    )
  }
  const problem = senderProblem(
    mapped.value.profile.sender.address,
    readWranglerSummary(readFileSync(WRANGLER_CONFIG, 'utf8')).senderDomains,
  )
  if (problem !== null) throw new CliError(problem)
  const resume = chooseResume(values, configPath, mapped.value.resumePath)

  for (const warning of mapped.value.warnings) console.log(`Warning: ${warning}`)
  const kvNote = resume === null ? '' : ` and KV ${KV_BINDING}`
  const applying = values.apply ? ' (applying)' : ''
  printPlan(`Import outreach profile into ${describeTarget(where)}${kvNote}${applying}`, [
    `Would import profile: ${summary(mapped.value, resume)}`,
  ])
  if (!values.apply) {
    printPlanOnly()
    return
  }

  const now = Date.now()
  const row: ResumeRow | null =
    resume === null
      ? null
      : {
          id: newId('att', now),
          filename: resume.filename,
          contentType: resume.contentType,
          sizeBytes: resume.bytes.length,
        }
  // KV first, D1 second: a failed SQL step leaves one unreferenced object, never a row pointing at nothing.
  if (resume !== null && row !== null) putResume(where, row, resume.bytes)
  d1ExecuteStatements(
    where,
    profileImportStatements({ profile: mapped.value.profile, resume: row, now, day: utcDay(now) }),
  )
  console.log(`Imported profile: ${summary(mapped.value, resume)}`)
}

await runCli(main, redact)
