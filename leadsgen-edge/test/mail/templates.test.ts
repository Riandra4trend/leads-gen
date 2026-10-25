import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TTemplate } from '../../src/contracts/api'
import { resetDb } from '../support/db'
import { apiClient, type ApiClient } from './api'
import { auditActions, NOW } from './helpers'

const db = env.DB
let api: ApiClient

async function create(
  name: string,
  subject = 'Hi {{first_name}}',
  body = 'Hello {{ company }}',
): Promise<TTemplate> {
  const response = await api.send('POST', '/api/mail/templates', { name, subject, body })
  expect(response.status).toBe(201)
  return response.body as unknown as TTemplate
}

describe('templates (6.2.9)', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('creates a template and lists the placeholders it uses', async () => {
    const template = await create('  Intro  ')
    expect(template).toEqual({
      id: 'tpl_000001',
      name: 'Intro',
      subject: 'Hi {{first_name}}',
      body: 'Hello {{ company }}',
      variables: ['first_name', 'company'],
      version: 1,
      created_by: { id: api.user.id, email: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
      updated_by: { id: api.user.id, email: 'riandradiva@weaveward.com', name: 'Riandra Diva' },
      created_at: new Date(NOW).toISOString(),
      updated_at: new Date(NOW).toISOString(),
    })
    expect((await api.get(`/api/mail/templates/${template.id}`)).body).toEqual(template)
    expect(await auditActions(db)).toEqual(['settings.template_created'])
  })

  it('keeps names unique without regard to case', async () => {
    await create('Intro')
    const duplicate = await api.send('POST', '/api/mail/templates', {
      name: 'intro',
      subject: '',
      body: '',
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body).toMatchObject({ code: 'duplicate' })
    expect(
      (await api.send('POST', '/api/mail/templates', { name: '   ', subject: '', body: '' }))
        .status,
    ).toBe(400)
    expect(await auditActions(db)).toEqual(['settings.template_created'])
  })

  it('updates under optimistic concurrency and refuses a duplicate rename', async () => {
    const intro = await create('Intro')
    await create('Follow-up')
    const updated = await api.send('PUT', `/api/mail/templates/${intro.id}`, {
      name: 'Intro v2',
      subject: 'Hello',
      body: 'Body',
      version: 1,
    })
    expect(updated.body).toMatchObject({ name: 'Intro v2', version: 2, variables: [] })
    const stale = await api.send('PUT', `/api/mail/templates/${intro.id}`, {
      name: 'Intro v3',
      subject: 'x',
      body: 'y',
      version: 1,
    })
    expect(stale.status).toBe(409)
    expect(stale.body).toMatchObject({ code: 'version_conflict', details: { current_version: 2 } })
    const rename = await api.send('PUT', `/api/mail/templates/${intro.id}`, {
      name: 'FOLLOW-UP',
      subject: 'x',
      body: 'y',
      version: 2,
    })
    expect(rename.status).toBe(409)
    expect(rename.body).toMatchObject({ code: 'duplicate' })
    expect(await auditActions(db)).toEqual([
      'settings.template_created',
      'settings.template_created',
      'settings.template_updated',
    ])
  })

  it('searches, sorts and paginates', async () => {
    await create('Beta')
    api.h.clock.advance(1000)
    await create('alpha', 'Quarterly update')
    api.h.clock.advance(1000)
    await create('Gamma')
    const byUpdate = await api.get('/api/mail/templates')
    expect((byUpdate.body?.data as TTemplate[]).map((t) => t.name)).toEqual([
      'Gamma',
      'alpha',
      'Beta',
    ])
    const byName = await api.get('/api/mail/templates?sort=name&order=asc')
    expect((byName.body?.data as TTemplate[]).map((t) => t.name)).toEqual([
      'alpha',
      'Beta',
      'Gamma',
    ])
    const search = await api.get('/api/mail/templates?q=quarterly')
    expect((search.body?.data as TTemplate[]).map((t) => t.name)).toEqual(['alpha'])
    const page = await api.get('/api/mail/templates?per_page=2&page=2')
    expect(page.body?.pagination).toEqual({ page: 2, per_page: 2, total: 3, total_pages: 2 })
    expect((await api.get('/api/mail/templates?sort=subject')).status).toBe(400)
  })

  it('deletes templates and 404s afterwards', async () => {
    const template = await create('Intro')
    expect((await api.send('DELETE', `/api/mail/templates/${template.id}`)).status).toBe(204)
    expect((await api.get(`/api/mail/templates/${template.id}`)).status).toBe(404)
    expect((await api.send('DELETE', `/api/mail/templates/${template.id}`)).status).toBe(404)
    expect(await auditActions(db)).toEqual([
      'settings.template_created',
      'settings.template_deleted',
    ])
  })
})
