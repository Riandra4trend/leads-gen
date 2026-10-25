import { describe, expect, it } from 'vitest'
import { runHuntInMemory, type InMemoryHunt } from '../../src/leads/hunt-core'
import type { HuntCriteria, HuntEvent } from '../../src/leads/types'
import { LegacyError } from '../../src/lib/errors'
import {
  fixedDirectory,
  memoryPorts,
  MemoryRepository,
  recordingMailer,
  type RecordingMailer,
} from './fakes'
import { rustProfile, SCENARIO_CONTACTS, SCENARIO_FOUNDERS, scenarioStartups } from './support'

function criteria(dryRun: boolean, limit: number | null): HuntCriteria {
  return { batch: 'W24', team_size: { min: 1, max: 10 }, industry: null, limit, dry_run: dryRun }
}

type Setup = {
  repository?: MemoryRepository
  mailer?: RecordingMailer
  withResume?: boolean
  dailyLimit?: number
  criteria: HuntCriteria
  suppressed?: string[]
}

function hunt(setup: Setup) {
  const repository = setup.repository ?? new MemoryRepository()
  const mailer = setup.mailer ?? recordingMailer()
  const events: HuntEvent[] = []
  let waits = 0
  const input: InMemoryHunt = {
    criteria: setup.criteria,
    directory: fixedDirectory(scenarioStartups()),
    ports: memoryPorts(repository, SCENARIO_FOUNDERS, SCENARIO_CONTACTS, setup.suppressed),
    mailer,
    profile: rustProfile(setup.withResume ?? true, setup.dailyLimit ?? 10),
    day: '2026-10-25',
    pace: () => {
      waits += 1
    },
    progress: { onDiscovered: () => {}, onEvent: (event) => events.push(event) },
  }
  return { input, repository, mailer, events, waits: () => waits }
}

describe('hunt use case (ported from leadsgen-core/tests/hunt_usecase.rs)', () => {
  it('hunt_sends_records_and_skips_duplicates', async () => {
    const run = hunt({
      repository: MemoryRepository.seeded('beta'),
      criteria: criteria(false, null),
    })
    const report = await runHuntInMemory(run.input)

    expect(report.discovered).toBe(4)
    expect(report.already_processed).toBe(1)
    expect(report.applied).toBe(2)
    expect(report.skipped_no_website).toBe(1)
    expect(run.waits()).toBe(2)

    const sent = run.mailer.sent
    expect(sent).toHaveLength(2)
    expect(sent[0].to).toBe('grace@alpha.com')
    expect(sent[0].subject).toBe('alpha Inc x Ada')
    expect(sent[0].body).toBe('Hi Grace, loved alpha Inc in Fintech.')
    expect(sent[0].attachments).toHaveLength(1)
    expect(sent[1].body).toBe('Hi there, loved delta Inc in Fintech.')

    expect(run.repository.statuses()).toEqual([
      ['beta', 'APPLIED'],
      ['alpha', 'APPLIED'],
      ['gamma', 'SKIPPED'],
      ['delta', 'APPLIED'],
    ])
  })

  it('dry_run_previews_without_sending_or_recording', async () => {
    const run = hunt({ withResume: false, criteria: criteria(true, 2) })
    const report = await runHuntInMemory(run.input)

    expect(report.previewed).toBe(1)
    expect(report.no_contact).toBe(1)
    expect(run.mailer.sent).toEqual([])
    expect(run.repository.statuses()).toEqual([])
    expect(run.events.map((event) => event.outcome)).toEqual([
      { kind: 'previewed' },
      { kind: 'no_contact' },
    ])
    expect(run.events[0].email?.to).toBe('grace@alpha.com')
  })

  it('missing_contact_is_recorded_and_failed_send_is_not', async () => {
    const run = hunt({
      mailer: recordingMailer('hello@delta.com'),
      criteria: criteria(false, null),
    })
    const report = await runHuntInMemory(run.input)

    expect(report.no_contact).toBe(1)
    expect(report.send_failed).toBe(1)
    expect(run.repository.statuses()).toContainEqual(['beta', 'FAILED_NO_CONTACT'])
    expect(run.repository.statuses().some(([slug]) => slug === 'delta')).toBe(false)
    expect(run.events[3].outcome).toEqual({ kind: 'send_failed', detail: 'mailer error: rejected' })
  })

  it('daily_limit_stops_sending', async () => {
    const run = hunt({ dailyLimit: 1, criteria: criteria(false, null) })
    const report = await runHuntInMemory(run.input)

    expect(report.applied).toBe(1)
    expect(report.daily_limit_reached).toBe(true)
    expect(run.mailer.sent).toHaveLength(1)
  })

  it('real_run_requires_resume', async () => {
    const run = hunt({ withResume: false, criteria: criteria(false, null) })
    await expect(runHuntInMemory(run.input)).rejects.toThrow(
      new LegacyError(
        400,
        'invalid input: a resume attachment is required unless running with dry run',
      ),
    )
  })
})

describe('hunt use case edge rules', () => {
  it('a limit of 0 processes nothing, not even already-processed events', async () => {
    const run = hunt({ repository: MemoryRepository.seeded('alpha'), criteria: criteria(false, 0) })
    const report = await runHuntInMemory(run.input)
    expect(run.events).toEqual([])
    expect(report).toMatchObject({ discovered: 4, already_processed: 0, applied: 0 })
  })

  it('already processed startups do not count toward the limit or wait', async () => {
    const run = hunt({ repository: MemoryRepository.seeded('alpha'), criteria: criteria(true, 1) })
    const report = await runHuntInMemory(run.input)
    expect(run.events.map((event) => [event.slug, event.outcome.kind])).toEqual([
      ['alpha', 'already_processed'],
      ['beta', 'no_contact'],
    ])
    expect(report.daily_limit_reached).toBe(false)
    expect(run.waits()).toBe(0)
  })

  it('a suppressed contact is a missing contact (D6)', async () => {
    const run = hunt({ criteria: criteria(false, null), suppressed: ['grace@alpha.com'] })
    await runHuntInMemory(run.input)
    expect(run.events[0]).toEqual({
      slug: 'alpha',
      company_name: 'alpha Inc',
      outcome: { kind: 'no_contact' },
      contact: null,
      email: null,
    })
    expect(run.repository.statuses()[0]).toEqual(['alpha', 'FAILED_NO_CONTACT'])
  })

  it('a final send that uses up the budget leaves daily_limit_reached false', async () => {
    const run = hunt({ dailyLimit: 2, criteria: criteria(false, null) })
    const report = await runHuntInMemory(run.input)
    expect(report).toMatchObject({ applied: 2, daily_limit_reached: false })
  })

  it('validates in Rust order: batch, then resume, then daily limit', async () => {
    const blank = hunt({ withResume: false, criteria: { ...criteria(false, null), batch: '  ' } })
    await expect(runHuntInMemory(blank.input)).rejects.toThrow(
      'invalid input: batch must not be empty',
    )
    const zero = hunt({ dailyLimit: 0, criteria: criteria(false, null) })
    await expect(runHuntInMemory(zero.input)).rejects.toThrow(
      'invalid input: daily limit is zero, nothing can be sent',
    )
    const dry = hunt({ withResume: false, dailyLimit: 0, criteria: criteria(true, null) })
    await expect(runHuntInMemory(dry.input)).resolves.toMatchObject({ previewed: 2 })
  })
})
