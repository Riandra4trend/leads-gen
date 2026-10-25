import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { TIdentity } from '../../src/contracts/api'
import { resetDb } from '../support/db'
import { apiClient, type ApiClient } from './api'
import { auditActions, NOW } from './helpers'

const db = env.DB
let api: ApiClient

async function create(body: Record<string, unknown>): Promise<TIdentity> {
  const response = await api.send('POST', '/api/mail/identities', body)
  expect(response.status).toBe(201)
  return response.body as unknown as TIdentity
}

describe('identities (6.2.5)', () => {
  beforeEach(async () => {
    await resetDb(db)
    api = await apiClient()
  })

  it('creates identities under the sender rule and lists them by address', async () => {
    const sales = await create({
      address: ' Sales@Weaveward.com ',
      display_name: 'Weaveward <Sales>\r\n',
      signature: 'Cheers,\nThe team',
      is_default: true,
    })
    expect(sales).toEqual({
      id: 'idn_000001',
      address: 'sales@weaveward.com',
      display_name: 'Weaveward Sales',
      signature: 'Cheers,\nThe team',
      is_default: true,
      created_at: new Date(NOW).toISOString(),
      updated_at: new Date(NOW).toISOString(),
    })
    await create({ address: 'ari@weaveward.com' })
    const list = await api.get('/api/mail/identities')
    expect((list.body?.data as TIdentity[]).map((identity) => identity.address)).toEqual([
      'ari@weaveward.com',
      'sales@weaveward.com',
    ])
    expect(await auditActions(db)).toEqual([
      'settings.identity_created',
      'settings.identity_created',
    ])
  })

  it('refuses addresses outside SENDER_DOMAINS, reserved names and duplicates', async () => {
    for (const address of [
      'jane@gmail.com',
      'postmaster@weaveward.com',
      'no-reply@weaveward.com',
      'bad',
    ]) {
      const response = await api.send('POST', '/api/mail/identities', { address })
      expect(response.status).toBe(400)
      expect(response.body).toMatchObject({
        code: 'validation_failed',
        details: { fields: { address: expect.any(String) } },
      })
    }
    await create({ address: 'sales@weaveward.com' })
    const duplicate = await api.send('POST', '/api/mail/identities', {
      address: 'sales@weaveward.com',
    })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body).toMatchObject({ code: 'duplicate' })
    const longName = await api.send('POST', '/api/mail/identities', {
      address: 'x@weaveward.com',
      display_name: 'n'.repeat(101),
    })
    expect(longName.status).toBe(400)
  })

  it('keeps a single default identity', async () => {
    const first = await create({ address: 'sales@weaveward.com', is_default: true })
    const second = await create({ address: 'ari@weaveward.com', is_default: true })
    expect(second.is_default).toBe(true)
    expect((await api.get('/api/mail/identities')).body?.data).toMatchObject([
      { id: second.id, is_default: true },
      { id: first.id, is_default: false },
    ])
    const promoted = await api.send('PATCH', `/api/mail/identities/${first.id}`, {
      is_default: true,
    })
    expect(promoted.body).toMatchObject({ is_default: true })
    const defaults = await db
      .prepare('SELECT COUNT(*) AS n FROM identities WHERE is_default = 1')
      .first<{ n: number }>()
    expect(defaults?.n).toBe(1)
  })

  it('patches display name and signature, and 404s for unknown ids', async () => {
    const identity = await create({ address: 'sales@weaveward.com', is_default: true })
    const patched = await api.send('PATCH', `/api/mail/identities/${identity.id}`, {
      display_name: null,
      signature: 'Best',
    })
    expect(patched.status).toBe(200)
    expect(patched.body).toMatchObject({ display_name: null, signature: 'Best', is_default: true })
    const missing = await api.send('PATCH', '/api/mail/identities/idn_missing', {
      is_default: true,
    })
    expect(missing.status).toBe(404)
    expect(((await api.get('/api/mail/identities')).body?.data as TIdentity[])[0].is_default).toBe(
      true,
    )
    expect(await auditActions(db)).toEqual([
      'settings.identity_created',
      'settings.identity_updated',
    ])
  })

  it('deletes identities with an audit row', async () => {
    const identity = await create({ address: 'sales@weaveward.com' })
    expect((await api.send('DELETE', `/api/mail/identities/${identity.id}`)).status).toBe(204)
    expect((await api.send('DELETE', `/api/mail/identities/${identity.id}`)).status).toBe(404)
    expect(await auditActions(db)).toEqual([
      'settings.identity_created',
      'settings.identity_deleted',
    ])
    expect((await api.send('PUT', `/api/mail/identities/${identity.id}`, {})).status).toBe(405)
  })
})
