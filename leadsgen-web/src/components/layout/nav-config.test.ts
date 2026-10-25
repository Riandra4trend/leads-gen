import { describe, expect, it } from 'vitest'
import type { TSettings } from '@/apis/settings/types'
import { campaignIdOf, documentTitleFor, pageTitlesFor, visibleNavGroups } from './nav-config'
import { quotaTone } from './quota-badge'
import { systemNotice } from './system-banner'

const RUST_SETTINGS: TSettings = {
  mailer_provider: 'Resend',
  mailer_configured: true,
  sender: 'Riandra Diva <riandradiva@weaveward.com>',
  resume_loaded: true,
  hunt_running: false,
}

const EDGE_SETTINGS: TSettings = {
  ...RUST_SETTINGS,
  capabilities: [
    'auth',
    'mail',
    'inbox',
    'campaigns',
    'templates',
    'suppressions',
    'activity',
    'profile',
    'hunt_control',
  ],
}

const QUOTA = {
  day: '2026-10-25',
  sent_today: 12,
  daily_cap: 50,
  remaining: 38,
  outreach_sent_today: 5,
  outreach_daily_limit: 20,
  resets_at: '2026-10-26T00:00:00.000Z',
  paused_until: null,
  pause_reason: null,
} as const

function navShape(settings: TSettings | undefined) {
  return visibleNavGroups(settings).map((group) => [
    group.label,
    group.items.map((item) => item.label),
  ])
}

describe('visibleNavGroups', () => {
  const legacy = [['Outreach', ['Explore', 'Auto hunt', 'Applications']]]

  it('shows only the Outreach group while settings load', () => {
    expect(navShape(undefined)).toEqual(legacy)
  })

  it('shows exactly the legacy sidebar on the Rust server', () => {
    expect(navShape(RUST_SETTINGS)).toEqual(legacy)
  })

  it('shows every group on the edge', () => {
    expect(navShape(EDGE_SETTINGS)).toEqual([
      ['Mail', ['Inbox', 'Drafts', 'Scheduled', 'Sent']],
      ['Campaigns', ['Campaigns', 'Templates']],
      ['Outreach', ['Explore', 'Auto hunt', 'Applications']],
      ['Workspace', ['Activity', 'Settings']],
    ])
  })

  it('hides items and empty groups whose capability is missing', () => {
    expect(navShape({ ...RUST_SETTINGS, capabilities: ['auth', 'mail'] })).toEqual([
      ['Mail', ['Drafts', 'Scheduled', 'Sent']],
      ['Outreach', ['Explore', 'Auto hunt', 'Applications']],
      ['Workspace', ['Settings']],
    ])
  })
})

describe('page titles', () => {
  it('keeps the legacy breadcrumb for the outreach pages', () => {
    expect(pageTitlesFor('/explore')).toEqual(['Explore'])
    expect(pageTitlesFor('/hunt')).toEqual(['Auto hunt'])
    expect(pageTitlesFor('/applications')).toEqual(['Applications'])
  })

  it('names mail and settings pages with their section', () => {
    expect(pageTitlesFor('/mail/inbox')).toEqual(['Mail', 'Inbox'])
    expect(pageTitlesFor('/mail/inbox/')).toEqual(['Mail', 'Inbox'])
    expect(pageTitlesFor('/settings/profile')).toEqual(['Settings', 'Profile'])
    expect(pageTitlesFor('/campaigns/cmp_123')).toEqual(['Campaigns', 'Campaign'])
    expect(pageTitlesFor('/nowhere')).toEqual(['Leads Gen'])
  })

  it('names the campaign detail page after the campaign once it loads', () => {
    expect(pageTitlesFor('/campaigns/cmp_123', 'October launch')).toEqual([
      'Campaigns',
      'October launch',
    ])
    expect(pageTitlesFor('/campaigns', 'October launch')).toEqual(['Campaigns'])
    expect(campaignIdOf('/campaigns/cmp_123')).toBe('cmp_123')
    expect(campaignIdOf('/campaigns/cmp_123/')).toBe('cmp_123')
    expect(campaignIdOf('/campaigns')).toBeNull()
    expect(campaignIdOf('/campaigns/a%2Fb')).toBe('a/b')
    expect(campaignIdOf('/campaigns/%E0%A4%A')).toBe('%E0%A4%A')
  })

  it('builds the document title with the unread count', () => {
    expect(documentTitleFor(['Mail', 'Inbox'], 3)).toBe('(3) Inbox · Leads Gen')
    expect(documentTitleFor(['Explore'], 0)).toBe('Explore · Leads Gen')
    expect(documentTitleFor(['Leads Gen'], 0)).toBe('Leads Gen')
  })
})

describe('quotaTone', () => {
  it('is success under 70 percent, warning from 70 percent and destructive at the cap', () => {
    expect(quotaTone({ ...QUOTA, sent_today: 34, remaining: 16 })).toBe('success')
    expect(quotaTone({ ...QUOTA, sent_today: 35, remaining: 15 })).toBe('warning')
    expect(quotaTone({ ...QUOTA, sent_today: 50, remaining: 0 })).toBe('destructive')
    expect(quotaTone({ ...QUOTA, sent_today: 0, daily_cap: 0, remaining: 0 })).toBe('destructive')
  })
})

describe('systemNotice', () => {
  const now = Date.parse('2026-10-25T09:15:00.000Z')
  const healthy = {
    scheduler_healthy: true,
    last_tick_at: '2026-10-25T09:14:00.000Z',
    provider_health: 'ok',
    provider_detail: null,
  } as const

  it('stays hidden on the Rust server and when everything is healthy', () => {
    expect(systemNotice(RUST_SETTINGS, now)).toBeNull()
    expect(systemNotice({ ...EDGE_SETTINGS, system: healthy, quota: QUOTA }, now)).toBeNull()
  })

  it('reports a provider configuration error first', () => {
    const settings: TSettings = {
      ...EDGE_SETTINGS,
      quota: { ...QUOTA, remaining: 0 },
      system: { ...healthy, provider_health: 'config_error', provider_detail: 'Invalid API key' },
    }
    expect(systemNotice(settings, now)).toMatchObject({
      title: 'Sending is paused',
      description: 'Invalid API key',
      destructive: true,
    })
  })

  it('reports a stalled scheduler', () => {
    const settings: TSettings = {
      ...EDGE_SETTINGS,
      quota: QUOTA,
      system: { ...healthy, scheduler_healthy: false },
    }
    expect(systemNotice(settings, now)?.title).toBe('Scheduled sends are delayed')
  })

  it('reports a reached or disabled daily cap', () => {
    expect(
      systemNotice({ ...EDGE_SETTINGS, system: healthy, quota: { ...QUOTA, remaining: 0 } }, now)
        ?.title,
    ).toBe('Daily cap reached')
    expect(
      systemNotice(
        { ...EDGE_SETTINGS, system: healthy, quota: { ...QUOTA, daily_cap: 0, remaining: 0 } },
        now,
      )?.title,
    ).toBe('Sending is turned off')
  })
})
