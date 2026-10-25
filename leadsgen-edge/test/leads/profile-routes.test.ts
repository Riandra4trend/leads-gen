import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TProfile } from '../../src/contracts/api'
import { OUTREACH_TEMPLATE_VARIABLES } from '../../src/contracts/profile'
import { RESUME_MAX_BYTES } from '../../src/leads/profile-routes'
import type { SeededUser } from '../support/auth'
import { countRows, resetDb } from '../support/db'
import { getRequest, jsonRequest } from '../support/requests'
import { toRequest } from '../support/worker'
import { LEADS_NOW, leadsHarness, signIn, type LeadsHarness } from './support'

const db = env.DB
let user: SeededUser
let cookie: string
let h: LeadsHarness

const PDF_BASE64 = btoa('%PDF-1.4 test resume')

const INPUT = {
  applicant: {
    name: 'Riandra Diva',
    email: 'riandradiva@weaveward.com',
    portfolio: 'https://weaveward.com',
    max_highlights: 2,
    highlights: [
      { text: 'Built an LLM agent', keywords: ['ai', 'agent'], pinned: false },
      { text: 'Led a team', keywords: [], pinned: true },
    ],
  },
  template: { subject: 'Hi {{company_name}}', body: 'Hello {{founder_first_name}}' },
  outreach: { daily_limit: 15, min_delay_secs: 2, max_delay_secs: 5 },
  sender: { address: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
}

async function getProfile(): Promise<TProfile> {
  const response = await h.worker.fetch(getRequest('/api/profile', { cookie }), undefined, h.env)
  expect(response.status).toBe(200)
  return (await response.json()) as TProfile
}

async function putProfile(body: unknown) {
  return h.worker.fetch(
    jsonRequest('/api/profile', { method: 'PUT', body, cookie }),
    undefined,
    h.env,
  )
}

async function upload(body: string, query = 'filename=Resume.pdf&content_type=application/pdf') {
  return h.worker.fetch(
    toRequest(`/api/profile/resume?${query}`, {
      method: 'PUT',
      headers: {
        cookie,
        'sec-fetch-site': 'same-origin',
        'content-type': 'text/plain',
        'content-length': String(body.length),
      },
      body,
    }),
    undefined,
    h.env,
  )
}

async function removeResume() {
  return h.worker.fetch(
    jsonRequest('/api/profile/resume', { method: 'DELETE', cookie }),
    undefined,
    h.env,
  )
}

async function auditActions(): Promise<string[]> {
  const rows = await db
    .prepare('SELECT action FROM audit_log ORDER BY id')
    .all<{ action: string }>()
  return rows.results.map((row) => row.action)
}

beforeEach(async () => {
  await resetDb(db)
  ;({ user, cookie } = await signIn(db))
  h = leadsHarness()
})

describe('GET and PUT /api/profile', () => {
  it('returns the default profile', async () => {
    expect(await getProfile()).toEqual({
      applicant: { name: '', email: '', portfolio: null, max_highlights: 3, highlights: [] },
      template: { subject: '', body: '' },
      outreach: { daily_limit: 20, min_delay_secs: 2, max_delay_secs: 5 },
      sender: { address: '', name: null },
      resume: null,
      variables: [...OUTREACH_TEMPLATE_VARIABLES],
      version: 1,
      updated_at: null,
      updated_by: null,
    })
  })

  it('saves a valid profile, bumps the version and audits it', async () => {
    const response = await putProfile({ ...INPUT, version: 1 })
    expect(response.status).toBe(200)
    const profile = (await response.json()) as TProfile
    expect(profile).toMatchObject({ ...INPUT, version: 2, resume: null })
    expect(profile.updated_by).toEqual({ id: user.id, email: user.email, name: 'Riandra Diva' })
    expect(profile.updated_at).toBe(new Date(LEADS_NOW).toISOString())
    expect(await getProfile()).toEqual(profile)
    expect(await auditActions()).toEqual(['settings.profile_updated'])
  })

  it('answers 409 version_conflict on a stale version and writes no audit row', async () => {
    await putProfile({ ...INPUT, version: 1 })
    const stale = await putProfile({ ...INPUT, version: 1 })
    expect(stale.status).toBe(409)
    expect(await stale.json()).toEqual({
      error: 'the profile was changed by someone else; reload it',
      code: 'version_conflict',
      details: { current_version: 2 },
    })
    expect(await auditActions()).toEqual(['settings.profile_updated'])
  })

  it('validates the input with field errors', async () => {
    const cases: [unknown, string][] = [
      [{ ...INPUT }, 'version'],
      [
        { ...INPUT, version: 1, applicant: { ...INPUT.applicant, email: 'nope' } },
        'applicant.email',
      ],
      [
        { ...INPUT, version: 1, applicant: { ...INPUT.applicant, portfolio: 'ftp://x' } },
        'applicant.portfolio',
      ],
      [
        {
          ...INPUT,
          version: 1,
          outreach: { daily_limit: 15, min_delay_secs: 9, max_delay_secs: 5 },
        },
        'outreach.min_delay_secs',
      ],
      [{ ...INPUT, version: 1, template: { subject: '', body: 'x' } }, 'template.subject'],
      [
        { ...INPUT, version: 1, sender: { address: 'Me@weaveward.com', name: null } },
        'sender.address',
      ],
      [{ ...INPUT, version: 1, sender: { address: 'me@gmail.com', name: null } }, 'sender.address'],
      [
        { ...INPUT, version: 1, sender: { address: 'noreply@weaveward.com', name: null } },
        'sender.address',
      ],
    ]
    for (const [body, field] of cases) {
      const response = await putProfile(body)
      expect(response.status, field).toBe(400)
      const error = (await response.json()) as {
        code: string
        details: { fields: Record<string, string> }
      }
      expect(error.code).toBe('validation_failed')
      expect(Object.keys(error.details.fields), field).toContain(field)
    }
    expect(await auditActions()).toEqual([])
  })

  it('refuses highlights that would not fit the stored JSON', async () => {
    const highlights = Array.from({ length: 50 }, (_, index) => ({
      text: `${index}`.padEnd(500, 'x'),
      keywords: Array.from({ length: 20 }, () => 'k'.repeat(40)),
      pinned: false,
    }))
    const response = await putProfile({
      ...INPUT,
      version: 1,
      applicant: { ...INPUT.applicant, highlights },
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      code: 'validation_failed',
      details: { fields: { 'applicant.highlights': 'highlights must fit in 65536 characters' } },
    })
  })

  it('rejects other methods and cross-site writes', async () => {
    const post = await h.worker.fetch(
      jsonRequest('/api/profile', { method: 'POST', body: {}, cookie }),
      undefined,
      h.env,
    )
    expect(post.status).toBe(405)
    expect(post.headers.get('Allow')).toBe('GET, PUT, HEAD')
    const crossSite = await h.worker.fetch(
      toRequest('/api/profile', {
        method: 'PUT',
        headers: { cookie, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
        body: JSON.stringify({ ...INPUT, version: 1 }),
      }),
      undefined,
      h.env,
    )
    expect(crossSite.status).toBe(403)
  })
})

describe('resume upload, replacement, removal and download', () => {
  it('stores the base64 text in KV, points the profile at a new attachment and audits it', async () => {
    const response = await upload(PDF_BASE64, 'filename=..%2Fdocs%2FResume.PDF')
    expect(response.status).toBe(200)
    const profile = (await response.json()) as TProfile
    expect(profile.resume).toEqual({
      id: 'att_000001',
      filename: 'Resume.PDF',
      content_type: 'application/pdf',
      size_bytes: 20,
      uploaded_at: new Date(LEADS_NOW).toISOString(),
    })
    expect(profile.version).toBe(2)
    expect(await env.FILES.get('att/att_000001')).toBe(PDF_BASE64)
    const row = await db
      .prepare('SELECT purpose, encoding, kv_key, created_by FROM attachments')
      .first()
    expect(row).toEqual({
      purpose: 'resume',
      encoding: 'base64',
      kv_key: 'att/att_000001',
      created_by: user.id,
    })
    expect(await auditActions()).toEqual(['settings.resume_uploaded'])
  })

  it('validates the filename, the PDF signature, the size and the content type', async () => {
    const badName = await upload(PDF_BASE64, 'filename=resume.exe')
    expect(badName.status).toBe(400)
    expect(await badName.json()).toMatchObject({
      details: { fields: { filename: 'must end in .pdf, .doc, .docx or .txt' } },
    })
    const notPdf = await upload(btoa('plain text, not a pdf'), 'filename=cv.pdf')
    expect(notPdf.status).toBe(400)
    expect(await notPdf.json()).toMatchObject({
      details: { fields: { body: 'a .pdf resume must be a PDF file' } },
    })
    expect((await upload(btoa('plain text resume'), 'filename=cv.txt')).status).toBe(200)

    const oversized = `JVBERi${'A'.repeat(Math.ceil((RESUME_MAX_BYTES + 1) / 3) * 4 - 6)}`
    const tooBig = await upload(oversized, 'filename=big.pdf')
    expect(tooBig.status).toBe(413)
    expect(await tooBig.json()).toMatchObject({ code: 'payload_too_large' })

    const json = await h.worker.fetch(
      toRequest('/api/profile/resume?filename=cv.pdf', {
        method: 'PUT',
        headers: { cookie, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
        body: '{}',
      }),
      undefined,
      h.env,
    )
    expect(json.status).toBe(415)
    const missing = await upload(PDF_BASE64, 'content_type=application/pdf')
    expect(missing.status).toBe(400)
  })

  it('answers 429 when the day KV write budget is spent', async () => {
    await db
      .prepare(
        "INSERT INTO daily_counters (day, name, value) VALUES ('2026-10-25', 'kv_writes', 900)",
      )
      .run()
    const response = await upload(PDF_BASE64)
    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({
      error: "today's file storage budget is used up",
      code: 'storage_budget_exhausted',
      details: { resets_at: '2026-10-26T00:00:00.000Z' },
    })
    expect(await countRows(db, 'attachments')).toBe(0)
  })

  it('keeps the attachment of messages created before a replacement', async () => {
    const first = (await (await upload(PDF_BASE64)).json()) as TProfile
    await db
      .prepare(
        `INSERT INTO messages (id, kind, status, from_address, to_json, subject, body_text, yc_slug,
           provider_id, sent_at, created_at, updated_at)
         VALUES ('msg_old', 'outreach', 'sent', 'riandradiva@weaveward.com', '["jane@acme.ai"]', 's', 'b',
           'acme', 're_1', 1, 1, 1)`,
      )
      .run()
    await db
      .prepare(
        "INSERT INTO message_attachments (message_id, attachment_id, position) VALUES ('msg_old', ?1, 0)",
      )
      .bind(first.resume?.id ?? '')
      .run()

    const second = (await (
      await upload(btoa('%PDF-2.0 newer'), 'filename=new.pdf')
    ).json()) as TProfile
    expect(second.resume?.id).toBe('att_000002')
    expect(second.version).toBe(3)
    const link = await db
      .prepare("SELECT attachment_id FROM message_attachments WHERE message_id = 'msg_old'")
      .first()
    expect(link).toEqual({ attachment_id: 'att_000001' })
    expect(await env.FILES.get('att/att_000001')).toBe(PDF_BASE64)
    expect(await countRows(db, 'attachments')).toBe(2)
  })

  it('clears the pointer on DELETE, leaving the row for orphan cleanup', async () => {
    await upload(PDF_BASE64)
    const response = await removeResume()
    expect(response.status).toBe(200)
    const profile = (await response.json()) as TProfile
    expect(profile.resume).toBeNull()
    expect(profile.version).toBe(3)
    expect(await countRows(db, 'attachments')).toBe(1)
    const again = await removeResume()
    expect(((await again.json()) as TProfile).version).toBe(3)
    expect(await auditActions()).toEqual(['settings.resume_uploaded', 'settings.resume_removed'])
  })

  it('downloads the base64 text with the download profile', async () => {
    const none = await h.worker.fetch(
      getRequest('/api/profile/resume/content', { cookie }),
      undefined,
      h.env,
    )
    expect(none.status).toBe(404)
    expect(await none.json()).toEqual({ error: 'no resume has been uploaded', code: 'not_found' })

    await upload(PDF_BASE64, 'filename=Résumé.pdf')
    const response = await h.worker.fetch(
      getRequest('/api/profile/resume/content', { cookie }),
      undefined,
      h.env,
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(PDF_BASE64)
    expect(response.headers.get('Content-Disposition')).toBe(
      `attachment; filename="R_sum_.pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9.pdf`,
    )
    expect(response.headers.get('Content-Type')).toBe('text/plain; charset=utf-8')
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
    expect(response.headers.get('X-Attachment-Filename')).toBe('R%C3%A9sum%C3%A9.pdf')
    expect(response.headers.get('X-Attachment-Content-Type')).toBe('application/pdf')
  })

  it('feeds the settings resume flag', async () => {
    await upload(PDF_BASE64)
    const settings = await h.worker.fetch(getRequest('/api/settings', { cookie }), undefined, h.env)
    expect(await settings.json()).toMatchObject({ resume_loaded: true })
  })
})
