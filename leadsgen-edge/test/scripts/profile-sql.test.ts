import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TProfileInput } from '../../src/contracts/profile'
import { profileFromToml } from '../../scripts/lib/profile-mapping'
import {
  profileImportStatements,
  resumeKvKey,
  type ResumeRow,
} from '../../scripts/lib/profile-sql.mts'
import exampleToml from '../fixtures/scripts/leadsgen.example.toml?raw'
import { countRows, resetDb } from '../support/db'

const NOW = 1_767_225_600_000
const DAY = '2026-01-01'
const RESUME: ResumeRow = {
  id: 'att_01JDEVRESUME0000000000000',
  filename: "Ada's Resume.pdf",
  contentType: 'application/pdf',
  sizeBytes: 186_368,
}

function exampleProfile(): TProfileInput {
  const result = profileFromToml(exampleToml)
  if (!result.ok) throw new Error(result.errors.join('; '))
  return {
    ...result.value.profile,
    sender: { address: 'riandradiva@weaveward.com', name: "Riandra 'Diva'" },
  }
}

async function run(statements: string[]): Promise<void> {
  await env.DB.batch(statements.map((statement) => env.DB.prepare(statement)))
}

type ProfileRow = {
  applicant_name: string
  applicant_email: string
  portfolio: string | null
  max_highlights: number
  highlights_json: string
  template_subject: string
  template_body: string
  daily_limit: number
  min_delay_secs: number
  max_delay_secs: number
  sender_address: string
  sender_name: string | null
  resume_attachment_id: string | null
  version: number
  updated_at: number
}

async function profileRow(): Promise<ProfileRow | null> {
  return env.DB.prepare('SELECT * FROM outreach_profile WHERE id = 1').first<ProfileRow>()
}

describe('import-profile SQL', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
  })

  it('writes every profile field, the resume row, the KV counter and one audit row', async () => {
    const profile = exampleProfile()
    await run(profileImportStatements({ profile, resume: RESUME, now: NOW, day: DAY }))

    const row = await profileRow()
    expect(row).toMatchObject({
      applicant_name: 'Your Name',
      applicant_email: 'you@yourdomain.com',
      portfolio: 'https://yourdomain.com',
      max_highlights: 3,
      template_subject: profile.template.subject,
      template_body: profile.template.body,
      daily_limit: 20,
      min_delay_secs: 2,
      max_delay_secs: 5,
      sender_address: 'riandradiva@weaveward.com',
      sender_name: "Riandra 'Diva'",
      resume_attachment_id: RESUME.id,
      version: 2,
      updated_at: NOW,
    })
    expect(JSON.parse(row?.highlights_json ?? '[]')).toEqual(profile.applicant.highlights)

    const attachment = await env.DB.prepare('SELECT * FROM attachments WHERE id = ?1')
      .bind(RESUME.id)
      .first()
    expect(attachment).toMatchObject({
      kv_key: resumeKvKey(RESUME.id),
      purpose: 'resume',
      encoding: 'base64',
      filename: "Ada's Resume.pdf",
      content_type: 'application/pdf',
      size_bytes: 186_368,
      created_by: null,
      created_at: NOW,
    })
    expect(await env.DB.prepare('SELECT * FROM daily_counters').all()).toMatchObject({
      results: [{ day: DAY, name: 'kv_writes', value: 1 }],
    })
    const audit = await env.DB.prepare('SELECT * FROM audit_log').first()
    expect(audit).toMatchObject({
      actor_type: 'system',
      action: 'settings.profile_updated',
      subject_type: 'profile',
      subject_id: '1',
      summary: `Outreach profile imported from leadsgen.toml (4 highlights, resume Ada's Resume.pdf)`,
      detail_json: '{"source":"import-profile","highlights":4,"resume":true}',
    })
  })

  it('keeps the stored resume when no resume is imported', async () => {
    await run(
      profileImportStatements({ profile: exampleProfile(), resume: RESUME, now: NOW, day: DAY }),
    )
    await run(
      profileImportStatements({ profile: exampleProfile(), resume: null, now: NOW + 1, day: DAY }),
    )
    expect(await profileRow()).toMatchObject({
      resume_attachment_id: RESUME.id,
      version: 3,
      updated_at: NOW + 1,
    })
    expect(await countRows(env.DB, 'attachments')).toBe(1)
    expect(await countRows(env.DB, 'audit_log')).toBe(2)
  })

  it('stores a null portfolio and sender name', async () => {
    const profile = exampleProfile()
    profile.applicant.portfolio = null
    profile.sender.name = null
    await run(profileImportStatements({ profile, resume: null, now: NOW, day: DAY }))
    expect(await profileRow()).toMatchObject({ portfolio: null, sender_name: null })
    expect(await countRows(env.DB, 'daily_counters')).toBe(0)
  })
})
