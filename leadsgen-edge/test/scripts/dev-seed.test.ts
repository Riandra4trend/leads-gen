import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import devSeed from '../../seeds/dev.sql?raw'
import { countRows, resetDb } from '../support/db'

// seeds/dev.sql ends every statement with a semicolon at the end of a line, and no string holds one.
function statements(sql: string): string[] {
  const code = sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
  return code
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '')
}

async function seed(): Promise<void> {
  await env.DB.batch(statements(devSeed).map((statement) => env.DB.prepare(statement)))
}

describe('seeds/dev.sql', () => {
  beforeEach(async () => {
    await resetDb(env.DB)
  })

  it('adds three identities with one default and three templates, never users', async () => {
    await seed()
    const { results } = await env.DB.prepare(
      'SELECT address, is_default, signature FROM identities ORDER BY address',
    ).all<{ address: string; is_default: number; signature: string }>()
    expect(results.map((row) => [row.address, row.is_default])).toEqual([
      ['partnership@weaveward.com', 0],
      ['sales@weaveward.com', 1],
      ['support@weaveward.com', 0],
    ])
    expect(results[1].signature).toBe('Weaveward Sales\nhttps://weaveward.com')
    expect(await countRows(env.DB, 'templates')).toBe(3)
    expect(await countRows(env.DB, 'users')).toBe(0)
  })

  it('can run again without changing anything', async () => {
    await seed()
    await seed()
    expect(await countRows(env.DB, 'identities')).toBe(3)
    expect(await countRows(env.DB, 'templates')).toBe(3)
  })

  it('keeps an existing default identity as the default', async () => {
    await env.DB.prepare(
      `INSERT INTO identities (id, address, is_default, created_at, updated_at)
       VALUES ('idn_EXISTING', 'riandradiva@weaveward.com', 1, 1, 1)`,
    ).run()
    await seed()
    const defaults = await env.DB.prepare(
      'SELECT address FROM identities WHERE is_default = 1',
    ).all<{ address: string }>()
    expect(defaults.results).toEqual([{ address: 'riandradiva@weaveward.com' }])
  })

  it('uses only campaign variables the renderer knows plus the company column', async () => {
    await seed()
    const { results } = await env.DB.prepare('SELECT subject, body FROM templates').all<{
      subject: string
      body: string
    }>()
    const names = new Set(
      results.flatMap((row) =>
        [...`${row.subject}\n${row.body}`.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)].map(
          (match) => match[1],
        ),
      ),
    )
    expect([...names].sort()).toEqual([
      'company',
      'first_name',
      'name',
      'sender_email',
      'sender_name',
    ])
  })
})
