import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { createDeps } from '../../src/deps'
import { ensureMeta, storeBatchesStatements } from '../../src/leads/directory-store'
import { explore } from '../../src/leads/explore'
import { inspect } from '../../src/leads/inspect'
import { parseApplicationStatus, parseTeamSizeRange } from '../../src/leads/parsing'
import { renderOutreach } from '../../src/leads/personalization'
import { reviewedSend } from '../../src/leads/reviewed-send'
import { skipStartup } from '../../src/leads/skip'
import { trackerRepo } from '../../src/leads/tracker-repo'
import {
  newApplicationFor,
  type ExploreQuery,
  type HuntCriteria,
  type Startup,
} from '../../src/leads/types'
import { createBudget, REQUEST_LIMITS } from '../../src/lib/budget'
import { LegacyError } from '../../src/lib/errors'
import { pageRequest } from '../../src/lib/pagination'
import { fixedClock } from '../support/clock'
import { resetDb } from '../support/db'
import { fakeFetch } from '../support/fake-fetch'
import { sequentialIds } from '../support/ids'
import { testEnv } from '../support/worker'
import { fixedContacts, fixedFounders, MemoryRepository } from './fakes'
import {
  LEADS_NOW,
  MAIL_FAKES,
  realisticPipeline,
  rustProfile,
  rustStartup,
  SCENARIO_CONTACTS,
  SCENARIO_FOUNDERS,
  scenarioStartups,
  seedApplication,
  setupProfile,
  signIn,
  storeBatch,
} from './support'

const db = env.DB
const W24: HuntCriteria = {
  batch: 'W24',
  team_size: { min: 1, max: 10 },
  industry: null,
  limit: null,
  dry_run: true,
}

function query(overrides: Partial<ExploreQuery> = {}): ExploreQuery {
  return {
    search: null,
    hideContacted: false,
    sort: null,
    direction: 'asc',
    page: pageRequest(null, null),
    ...overrides,
  }
}

function directoryDeps() {
  return createDeps(testEnv(), {
    ...MAIL_FAKES,
    fetch: fakeFetch({}),
    clock: fixedClock(LEADS_NOW),
  })
}

async function exploreScenario(overrides: Partial<ExploreQuery> = {}) {
  const deps = directoryDeps()
  return explore(deps, createBudget(REQUEST_LIMITS, deps.clock), W24, query(overrides), LEADS_NOW)
}

describe('use cases (ported from leadsgen-core/tests/hunt_usecase.rs)', () => {
  beforeEach(async () => {
    await resetDb(db)
    await storeBatch(db, 'winter-2024', scenarioStartups(), LEADS_NOW)
  })

  it('status_summary_and_reset', async () => {
    const repository = trackerRepo(db)
    await seedApplication(db, 'alpha', 'APPLIED')
    await repository.record(newApplicationFor(rustStartup('beta', null), null, 'SKIPPED'))

    expect(await repository.summary()).toEqual({
      total: 2,
      applied: 1,
      skipped: 1,
      failed_no_contact: 0,
    })
    expect(await repository.reset('beta')).toBe(1)
    expect(await repository.reset(null)).toBe(1)
    expect(await repository.list(null)).toEqual([])
  })

  it('team_size_and_status_parsing', () => {
    expect(parseTeamSizeRange('1-10')).toEqual({ min: 1, max: 10 })
    expect(parseTeamSizeRange('5')).toEqual({ min: 5, max: 5 })
    expect(() => parseTeamSizeRange('10-1')).toThrow(LegacyError)
    expect(parseApplicationStatus('failed_no_contact')).toBe('FAILED_NO_CONTACT')
  })

  it('explore_annotates_known_statuses', async () => {
    await seedApplication(db, 'beta', 'APPLIED')
    const result = await exploreScenario()
    expect(result.data).toHaveLength(4)
    expect(result.batch_total).toBe(4)
    expect(result.tracked).toBe(1)
    expect(result.data[1].status).toBe('APPLIED')
    expect(result.data[0].status).toBeNull()

    await db.batch(
      storeBatchesStatements(
        db,
        [{ slug: 'winter-2024', name: 'Winter 2024', count: 4 }],
        LEADS_NOW,
      ),
    )
    const deps = directoryDeps()
    const batches = await ensureMeta(deps, createBudget(REQUEST_LIMITS, deps.clock), LEADS_NOW)
    expect(batches[0].count).toBe(4)
  })

  it('inspect_drafts_email_even_without_contact', async () => {
    const ports = {
      founders: fixedFounders(SCENARIO_FOUNDERS),
      contacts: fixedContacts(SCENARIO_CONTACTS),
      repository: new MemoryRepository(),
    }
    const found = await inspect(
      rustStartup('alpha', 'https://alpha.com'),
      rustProfile(true, 10),
      ports,
    )
    expect(found.email.to).toBe('grace@alpha.com')
    expect(found.founders).toHaveLength(1)
    expect(found.email.body.startsWith('Hi Grace')).toBe(true)

    const missing = await inspect(
      rustStartup('beta', 'https://beta.com'),
      rustProfile(true, 10),
      ports,
    )
    expect(missing.contact).toBeNull()
    expect(missing.email.to).toBe('')
    expect(missing.email.subject).toBe('beta Inc x Ada')
  })

  it('reviewed_email_is_sent_once_and_recorded', async () => {
    const { user } = await signIn(db)
    await setupProfile(db, { dailyLimit: 10 })
    const clock = fixedClock(Date.now())
    const pipeline = realisticPipeline(db, clock)
    const deps = createDeps(testEnv(), {
      ...MAIL_FAKES,
      clock,
      ids: sequentialIds(),
      fetch: fakeFetch({}),
      pipeline: () => pipeline,
    })
    const budget = createBudget(REQUEST_LIMITS, clock)
    const target = rustStartup('beta', 'https://beta.com')
    const edited = { to: ' ceo@beta.com ', subject: 'Custom subject', body: 'Custom body' }

    const result = await reviewedSend(
      deps,
      budget,
      user,
      { startup: target, email: edited },
      clock.now(),
    )
    expect(result).toEqual({ outcome: { kind: 'applied' } })
    const sent = pipeline.calls.create[0].input
    expect(sent.to).toBe('ceo@beta.com')
    expect(sent.subject).toBe('Custom subject')
    expect(sent.replyTo).toBe('ada@example.dev')
    expect(sent.resumeAttachmentId).toBe('att_resume')
    const rows = await trackerRepo(db).list(null)
    expect(rows.map((row) => [row.yc_slug, row.status])).toEqual([['beta', 'APPLIED']])

    await expect(
      reviewedSend(deps, budget, user, { startup: target, email: edited }, clock.now()),
    ).rejects.toThrow('invalid input: beta Inc was already applied to')
    await expect(
      reviewedSend(
        deps,
        budget,
        user,
        {
          startup: rustStartup('delta', null),
          email: { to: 'not-an-email', subject: 's', body: 'b' },
        },
        clock.now(),
      ),
    ).rejects.toThrow('invalid input: `not-an-email` is not a valid recipient address')
  })

  it('skip_records_skipped_status', async () => {
    const { user } = await signIn(db)
    await skipStartup(db, user, rustStartup('gamma', null), { at: 1, ip: null, requestId: 'req' })
    const rows = await trackerRepo(db).list(null)
    expect(rows.map((row) => [row.yc_slug, row.status])).toEqual([['gamma', 'SKIPPED']])
  })

  it('one_liner_clause_and_applicant_first_name_render_cleanly', () => {
    const template = {
      subject: '{{company_name}}',
      body: 'Saw {{company_name}} in YC {{batch}}{{one_liner_clause}}. {{applicant_first_name}}',
    }
    const applicant = {
      name: 'Ada Lovelace',
      email: 'ada@example.dev',
      portfolio: null,
      highlights: [],
      max_highlights: 3,
    }
    const withPitch: Startup = {
      ...rustStartup('alpha', null),
      one_liner: ' Payments for robots. ',
    }
    expect(renderOutreach(template, withPitch, null, applicant).body).toBe(
      'Saw alpha Inc in YC Winter 2024 ("Payments for robots"). Ada',
    )
    const withoutPitch: Startup = { ...rustStartup('beta', null), one_liner: '' }
    expect(renderOutreach(template, withoutPitch, null, applicant).body).toBe(
      'Saw beta Inc in YC Winter 2024. Ada',
    )
  })

  it('explore_searches_sorts_hides_and_paginates', async () => {
    await seedApplication(db, 'beta', 'APPLIED')
    const sorted = await exploreScenario({
      hideContacted: true,
      sort: 'name',
      direction: 'desc',
      page: pageRequest(1, 2),
    })
    expect(sorted.data.map((entry) => entry.startup.slug)).toEqual(['gamma', 'delta'])
    expect(sorted.pagination.total).toBe(3)
    expect(sorted.pagination.total_pages).toBe(2)
    expect(sorted.batch_total).toBe(4)

    const second = await exploreScenario({
      hideContacted: true,
      sort: 'name',
      direction: 'desc',
      page: pageRequest(2, 2),
    })
    expect(second.data[0].startup.slug).toBe('alpha')

    const searched = await exploreScenario({ search: '  DELTA ' })
    expect(searched.pagination.total).toBe(1)
  })
})
