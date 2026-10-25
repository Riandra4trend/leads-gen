import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TCampaign } from '@/apis/campaigns/types'
import type { TQuotaSummary } from '@/apis/settings/types'
import { formatTime } from '@/libs/datetime'
import {
  campaignActions,
  campaignContentSchema,
  campaignProgress,
  campaignStatusLine,
  contentDefaults,
  estimateText,
  hourlyLabel,
  isAutoPaused,
  launchChecks,
  missingLines,
  sameContent,
  sendingTime,
  startSummary,
  toCampaignUpdate,
} from './campaign-builder'

const DOMAINS = ['weaveward.com']

const COUNTS = {
  total: 120,
  pending: 100,
  queued: 4,
  sent: 10,
  failed: 2,
  skipped: 3,
  canceled: 1,
  delivered: 8,
  bounced: 1,
  complained: 0,
}

const CAMPAIGN: TCampaign = {
  id: 'cmp_1',
  name: 'October launch',
  status: 'draft',
  from_address: 'sales@weaveward.com',
  from_name: 'Weaveward Sales',
  counts: COUNTS,
  start_at: null,
  launched_at: null,
  completed_at: null,
  canceled_at: null,
  paused_reason: null,
  created_by: { id: 'usr_1', email: 'dev@weaveward.com', name: 'Dev User' },
  created_at: '2026-10-20T00:00:00.000Z',
  updated_at: '2026-10-20T00:00:00.000Z',
  reply_to: null,
  subject_template: 'Hi {{first_name}}',
  body_template: 'Hello {{first_name}} at {{company}}',
  include_opt_out: true,
  opt_out_text: 'Reply "unsubscribe" to stop.',
  throttle_per_minute: 2,
  attachments: [
    { id: 'att_1', filename: 'deck.pdf', content_type: 'application/pdf', size_bytes: 2048 },
  ],
  variables: ['email', 'company'],
  test_sent_at: null,
  last_error: null,
  version: 4,
  estimate: { remaining: 104, remaining_cap_today: 38, days_needed: 3 },
}

const QUOTA: TQuotaSummary = {
  day: '2026-10-25',
  sent_today: 12,
  daily_cap: 50,
  remaining: 38,
  outreach_sent_today: 5,
  outreach_daily_limit: 20,
  resets_at: '2026-10-26T00:00:00.000Z',
  paused_until: null,
  pause_reason: null,
}

describe('campaign content form', () => {
  const schema = campaignContentSchema(DOMAINS)
  const valid = contentDefaults(CAMPAIGN)

  it('round-trips a campaign into the update payload', () => {
    expect(toCampaignUpdate({ ...valid, from_name: '  ', reply_to: ' ' }, 4)).toEqual({
      name: 'October launch',
      from_address: 'sales@weaveward.com',
      from_name: null,
      reply_to: null,
      subject_template: 'Hi {{first_name}}',
      body_template: 'Hello {{first_name}} at {{company}}',
      include_opt_out: true,
      opt_out_text: 'Reply "unsubscribe" to stop.',
      throttle_per_minute: 2,
      attachment_ids: ['att_1'],
      version: 4,
    })
  })

  it('saves incomplete drafts but checks what is filled in', () => {
    expect(schema.safeParse({ ...valid, from_address: '', subject_template: '' }).success).toBe(
      true,
    )
    const problems = schema.safeParse({
      ...valid,
      name: ' ',
      from_address: 'noreply@weaveward.com',
      reply_to: 'not an address',
      throttle_per_minute: 6,
    })
    expect(problems.success).toBe(false)
    expect(problems.error?.issues.map((issue) => issue.path.join('.')).sort()).toEqual([
      'from_address',
      'name',
      'reply_to',
      'throttle_per_minute',
    ])
  })

  it('needs opt-out text only while the footer is on', () => {
    const blank = schema.safeParse({ ...valid, opt_out_text: ' ' })
    expect(blank.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['opt_out_text'])
    expect(schema.safeParse({ ...valid, include_opt_out: false, opt_out_text: '' }).success).toBe(
      true,
    )
  })

  it('limits attachments to three files and 10 MB', () => {
    const file = {
      id: 'a',
      filename: 'a.pdf',
      content_type: 'application/pdf',
      size_bytes: 4_000_000,
    }
    expect(schema.safeParse({ ...valid, attachments: [file, file, file] }).success).toBe(false)
    expect(
      schema.safeParse({
        ...valid,
        attachments: [file, { ...file, id: 'b' }, { ...file, id: 'c', size_bytes: 1 }],
      }).success,
    ).toBe(true)
    expect(
      schema.safeParse({
        ...valid,
        attachments: [
          file,
          { ...file, id: 'b' },
          { ...file, id: 'c' },
          { ...file, id: 'd', size_bytes: 1 },
        ],
      }).success,
    ).toBe(false)
  })

  it('notices content changed elsewhere but ignores version and counts', () => {
    expect(
      sameContent(CAMPAIGN, { ...CAMPAIGN, version: 9, counts: { ...COUNTS, total: 1 } }),
    ).toBe(true)
    expect(sameContent(CAMPAIGN, { ...CAMPAIGN, body_template: 'Changed' })).toBe(false)
    expect(sameContent(CAMPAIGN, { ...CAMPAIGN, attachments: [] })).toBe(false)
  })
})

describe('launchChecks', () => {
  it('passes a complete draft', () => {
    expect(launchChecks(CAMPAIGN, DOMAINS).every((check) => check.ok)).toBe(true)
    expect(
      launchChecks(CAMPAIGN, DOMAINS).find((check) => check.key === 'recipients')?.detail,
    ).toBe('100 ready to send, 3 skipped')
  })

  it('explains what blocks the launch', () => {
    const checks = launchChecks(
      {
        ...CAMPAIGN,
        from_address: 'sales@other.com',
        subject_template: '\r\n',
        body_template: '  ',
        counts: { ...COUNTS, pending: 0, skipped: 0 },
      },
      DOMAINS,
    )
    expect(checks.filter((check) => !check.ok).map((check) => [check.key, check.detail])).toEqual([
      ['sender', 'sales@other.com cannot send. Send from a lowercase address on weaveward.com.'],
      ['subject', 'Write a subject'],
      ['body', 'Write the message'],
      ['recipients', 'Add at least one recipient who is not suppressed'],
    ])
    expect(launchChecks({ ...CAMPAIGN, from_address: '' }, DOMAINS)[0].detail).toBe(
      'Choose who the campaign comes from',
    )
  })
})

describe('estimates and pacing', () => {
  it('describes the remaining work against the daily cap', () => {
    expect(estimateText(CAMPAIGN.estimate)).toBe(
      '104 recipients, 38 sends left today, about 3 days',
    )
    expect(estimateText({ remaining: 1, remaining_cap_today: 38, days_needed: 1 })).toBe(
      '1 recipient, 38 sends left today, can finish today',
    )
    expect(estimateText({ remaining: 5, remaining_cap_today: 0, days_needed: null })).toBe(
      '5 recipients, 0 sends left today, but sending is off because the daily cap is 0',
    )
    expect(estimateText({ remaining: 0, remaining_cap_today: 38, days_needed: 0 })).toBe(
      'Nothing left to send',
    )
  })

  it('turns the throttle into an hourly rate and a duration', () => {
    expect(hourlyLabel(2)).toBe('about 120 per hour')
    expect(sendingTime(1, 2)).toBe('about 1 minute')
    expect(sendingTime(50, 2)).toBe('about 25 minutes')
    expect(sendingTime(120, 2)).toBe('about 1 hour')
    expect(sendingTime(500, 2)).toBe('about 4 hours')
    expect(sendingTime(500, 3)).toBe('about 3 hours')
  })
})

describe('in Asia/Jakarta', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'Asia/Jakarta')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('summarizes a local start time with its UTC equivalent', () => {
    const summary = startSummary('2026-10-26T08:00')
    expect(summary).toContain('Asia/Jakarta')
    expect(summary).toContain(`(${formatTime('2026-10-26T01:00:00.000Z', 'UTC')} UTC)`)
    expect(startSummary('tomorrow')).toBeNull()
  })

  it('says why a running campaign is waiting', () => {
    const running = { ...CAMPAIGN, status: 'running' as const }
    const now = Date.parse('2026-10-25T09:00:00.000Z')
    expect(campaignStatusLine(running, QUOTA, now)).toBe('Sending 2 per minute')
    expect(campaignStatusLine(running, { ...QUOTA, remaining: 0 }, now)).toBe(
      `Waiting for the daily cap; resumes at ${formatTime(QUOTA.resets_at)}`,
    )
    expect(
      campaignStatusLine(running, { ...QUOTA, paused_until: '2026-10-25T10:00:00.000Z' }, now),
    ).toBe(`Sending is paused until ${formatTime('2026-10-25T10:00:00.000Z')}`)
  })
})

describe('campaign states', () => {
  it('names auto-pause reasons and asks for an acknowledgement', () => {
    const paused = { ...CAMPAIGN, status: 'paused' as const }
    expect(campaignStatusLine({ ...paused, paused_reason: 'complaint' }, QUOTA)).toBe(
      'Paused after a spam complaint',
    )
    expect(campaignStatusLine({ ...paused, paused_reason: 'user' }, QUOTA)).toBe(
      'Paused. Resume to continue sending.',
    )
    expect(isAutoPaused({ status: 'paused', paused_reason: 'bounce_rate' })).toBe(true)
    expect(isAutoPaused({ status: 'paused', paused_reason: 'user' })).toBe(false)
    expect(isAutoPaused({ status: 'running', paused_reason: null })).toBe(false)
  })

  it('offers only the transitions the server allows', () => {
    expect(campaignActions('draft')).toEqual(['delete'])
    expect(campaignActions('scheduled')).toEqual(['pause', 'cancel'])
    expect(campaignActions('running')).toEqual(['pause', 'cancel'])
    expect(campaignActions('paused')).toEqual(['resume', 'cancel'])
    expect(campaignActions('completed')).toEqual([])
    expect(campaignActions('canceled')).toEqual([])
  })

  it('measures progress over every final recipient state', () => {
    expect(campaignProgress(COUNTS)).toEqual({ processed: 16, total: 120, percent: 13 })
    expect(campaignProgress({ ...COUNTS, total: 0 })).toMatchObject({ percent: 0 })
  })

  it('lists missing values per variable', () => {
    expect(missingLines({ role: 1, company: 12, team: 0 })).toEqual([
      '{{company}}: 12 recipients without a value',
      '{{role}}: 1 recipient without a value',
    ])
  })
})
