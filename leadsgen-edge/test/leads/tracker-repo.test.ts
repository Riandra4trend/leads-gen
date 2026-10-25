import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { trackerRepo } from '../../src/leads/tracker-repo'
import type { ApplicationQuery, Startup } from '../../src/leads/types'
import { newApplicationFor } from '../../src/leads/types'
import { pageRequest } from '../../src/lib/pagination'
import { utcDay } from '../../src/lib/time'
import { resetDb } from '../support/db'
import { seedApplication } from './support'

const db = env.DB

function query(overrides: Partial<ApplicationQuery> = {}): ApplicationQuery {
  return {
    status: null,
    search: null,
    sort: 'applied_at',
    direction: 'desc',
    page: pageRequest(null, null),
    ...overrides,
  }
}

const LEDGERLY: Startup = {
  slug: 'ledgerly',
  name: 'Ledgerly',
  website: 'https://ledgerly.ai',
  batch: 'Winter 2024',
  team_size: 3,
  industries: ['Fintech'],
  one_liner: '',
  tags: [],
  description: '',
}

describe('tracker repository (ported from leadsgen-infra/tests/adapters.rs)', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('sqlite_repository_round_trip', async () => {
    const repository = trackerRepo(db)
    expect(await repository.exists('ledgerly')).toBe(false)
    await repository.record(newApplicationFor(LEDGERLY, null, 'FAILED_NO_CONTACT'))
    await repository.record(newApplicationFor(LEDGERLY, 'grace@ledgerly.ai', 'APPLIED'))

    expect(await repository.exists('ledgerly')).toBe(true)
    const rows = await repository.list(null)
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('APPLIED')
    expect(rows[0].contact_email).toBe('grace@ledgerly.ai')
    expect(await repository.countAppliedToday(utcDay(Date.now()))).toBe(1)
    expect(await repository.list('SKIPPED')).toEqual([])
    expect(await repository.reset(null)).toBe(1)
    expect(await repository.exists('ledgerly')).toBe(false)
  })

  it('sqlite_list_page_filters_sorts_and_paginates', async () => {
    const repository = trackerRepo(db)
    const rows: [string, string, 'APPLIED' | 'SKIPPED' | 'FAILED_NO_CONTACT'][] = [
      ['alpha', 'Alpha', 'APPLIED'],
      ['beta', 'beta_100%', 'SKIPPED'],
      ['gamma', 'Gamma', 'APPLIED'],
      ['delta', 'Delta', 'FAILED_NO_CONTACT'],
      ['epsilon', 'Epsilon', 'APPLIED'],
    ]
    for (const [slug, name, status] of rows) {
      await repository.record({
        yc_slug: slug,
        company_name: name,
        website: null,
        contact_email: `hi@${slug}.com`,
        status,
      })
    }

    const applied = await repository.listPage(
      query({ status: 'APPLIED', sort: 'company_name', direction: 'asc', page: pageRequest(2, 2) }),
    )
    expect(applied.pagination.total).toBe(3)
    expect(applied.pagination.total_pages).toBe(2)
    expect(applied.data).toHaveLength(1)
    expect(applied.data[0].company_name).toBe('Gamma')

    const literal = await repository.listPage(query({ search: '_100%' }))
    expect(literal.pagination.total).toBe(1)
    expect(literal.data[0].yc_slug).toBe('beta')

    const byEmail = await repository.listPage(query({ search: 'EPSILON.com' }))
    expect(byEmail.data[0].yc_slug).toBe('epsilon')

    const wildcard = await repository.listPage(query({ search: '%' }))
    expect(wildcard.pagination.total).toBe(1)
  })
})

describe('tracker repository on D1', () => {
  beforeEach(async () => {
    await resetDb(db)
  })

  it('keeps the row id on upsert and stamps applied_at as UTC text', async () => {
    const repository = trackerRepo(db)
    await seedApplication(db, 'ledgerly', 'SKIPPED')
    const [before] = await repository.list(null)
    await repository.record(newApplicationFor(LEDGERLY, 'grace@ledgerly.ai', 'APPLIED'))
    const after = await repository.find('ledgerly')
    expect(after?.id).toBe(before.id)
    expect(after?.company_name).toBe('Ledgerly')
    expect(after?.applied_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    expect(after?.applied_at).not.toBe(before.applied_at)
  })

  it('orders lists by applied_at then id, newest first, with id DESC as the page tie-break', async () => {
    const repository = trackerRepo(db)
    await seedApplication(db, 'b', 'APPLIED', { appliedAt: '2026-01-01 00:00:00', name: 'Same' })
    await seedApplication(db, 'a', 'APPLIED', { appliedAt: '2026-01-01 00:00:00', name: 'same' })
    await seedApplication(db, 'c', 'SKIPPED', { appliedAt: '2026-02-01 00:00:00', name: 'Other' })
    expect((await repository.list(null)).map((row) => row.yc_slug)).toEqual(['c', 'a', 'b'])
    const byName = await repository.listPage(query({ sort: 'company_name', direction: 'asc' }))
    expect(byName.data.map((row) => row.yc_slug)).toEqual(['c', 'a', 'b'])
    const byStatus = await repository.listPage(query({ sort: 'status', direction: 'asc' }))
    expect(byStatus.data.map((row) => row.yc_slug)).toEqual(['a', 'b', 'c'])
  })

  it('pages past the end with the real totals', async () => {
    const repository = trackerRepo(db)
    await seedApplication(db, 'a', 'APPLIED')
    const page = await repository.listPage(query({ page: pageRequest(5, 1) }))
    expect(page).toEqual({
      data: [],
      pagination: { page: 5, per_page: 1, total: 1, total_pages: 1 },
    })
  })

  it('counts applied rows for the given UTC day only', async () => {
    const repository = trackerRepo(db)
    await seedApplication(db, 'a', 'APPLIED', { appliedAt: '2026-10-25 23:59:59' })
    await seedApplication(db, 'b', 'APPLIED', { appliedAt: '2026-10-26 00:00:00' })
    await seedApplication(db, 'c', 'SKIPPED', { appliedAt: '2026-10-25 10:00:00' })
    expect(await repository.countAppliedToday('2026-10-25')).toBe(1)
    expect(await repository.countAppliedToday('2026-10-26')).toBe(1)
  })

  it('summarizes zeros on an empty tracker', async () => {
    expect(await trackerRepo(db).summary()).toEqual({
      total: 0,
      applied: 0,
      skipped: 0,
      failed_no_contact: 0,
    })
  })

  it('refuses to reset while a hunt is active', async () => {
    const repository = trackerRepo(db)
    await seedApplication(db, 'a', 'APPLIED')
    await db
      .prepare(
        `INSERT INTO hunt_runs (id, status, active_slot, criteria_json, dry_run, created_at, updated_at)
         VALUES ('hnt_1', 'preparing', 1, '{}', 1, 1, 1)`,
      )
      .run()
    expect(await repository.reset(null)).toBe(0)
    expect(await repository.huntActive()).toBe(true)
    expect(await repository.exists('a')).toBe(true)
  })
})
