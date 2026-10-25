import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flattenActivity, type TActivity, type TActivityResponse } from '@/apis/activity'
import { activityPeople, actorName, groupByDay, initialsOf, subjectRemoved } from './activity-feed'

const DEV = { id: 'usr_1', email: 'dev@weaveward.com', name: 'Dev User' }
const ANN = { id: 'usr_2', email: 'ann@weaveward.com', name: null }

function activity(id: number, at: string, partial: Partial<TActivity> = {}): TActivity {
  return {
    id,
    at,
    action: 'mail.sent',
    category: 'mail',
    summary: `Event ${id}`,
    actor_type: 'user',
    actor: DEV,
    subject_type: null,
    subject_id: null,
    detail: null,
    ...partial,
  }
}

function page(data: TActivity[], number: number): TActivityResponse {
  return { data, pagination: { page: number, per_page: 2, total: 5, total_pages: 3 } }
}

describe('activity feed', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'Asia/Jakarta')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('groups items by local day with friendly headings', () => {
    const now = Date.parse('2026-10-25T05:00:00.000Z')
    const days = groupByDay(
      [
        activity(3, '2026-10-25T01:00:00.000Z'),
        activity(2, '2026-10-24T18:00:00.000Z'),
        activity(1, '2026-10-24T16:00:00.000Z'),
      ],
      now,
    )
    expect(days.map((day) => [day.key, day.heading, day.items.map((item) => item.id)])).toEqual([
      ['2026-10-25', 'Today', [3, 2]],
      ['2026-10-24', 'Yesterday', [1]],
    ])
  })

  it('drops items repeated across pages when new events shift the offsets', () => {
    const items = flattenActivity([
      page([activity(5, '2026-10-25T01:00:00Z'), activity(4, '2026-10-25T00:00:00Z')], 1),
      page([activity(4, '2026-10-25T00:00:00Z'), activity(3, '2026-10-24T00:00:00Z')], 2),
    ])
    expect(items.map((item) => item.id)).toEqual([5, 4, 3])
  })

  it('lists me first, then the people seen in the feed', () => {
    const items = [
      activity(3, '2026-10-25T01:00:00Z', { actor: ANN }),
      activity(2, '2026-10-25T00:00:00Z', { actor_type: 'system', actor: null }),
      activity(1, '2026-10-24T00:00:00Z'),
    ]
    expect(activityPeople(items, DEV, undefined)).toEqual([
      { id: 'usr_1', label: 'Dev User (you)' },
      { id: 'usr_2', label: 'ann@weaveward.com' },
    ])
    expect(activityPeople([], undefined, 'usr_9')).toEqual([
      { id: 'usr_9', label: 'Selected person' },
    ])
  })

  it('names actors and their initials', () => {
    expect(actorName(activity(1, '2026-10-25T00:00:00Z'))).toBe('Dev User')
    expect(
      actorName(activity(1, '2026-10-25T00:00:00Z', { actor_type: 'webhook', actor: null })),
    ).toBe('Resend')
    expect(actorName(activity(1, '2026-10-25T00:00:00Z', { actor: null }))).toBe('A former user')
    expect(initialsOf('Dev User')).toBe('DU')
    expect(initialsOf('ann@weaveward.com')).toBe('AN')
    expect(initialsOf('riandra.diva@weaveward.com')).toBe('RD')
  })

  it('offers no link to a subject that was deleted', () => {
    const at = '2026-10-25T00:00:00Z'
    for (const action of [
      'campaign.deleted',
      'settings.template_deleted',
      'settings.identity_deleted',
    ]) {
      expect(subjectRemoved(activity(1, at, { action }))).toBe(true)
    }
    for (const action of ['campaign.updated', 'campaign.recipients_cleared', 'mail.canceled']) {
      expect(subjectRemoved(activity(1, at, { action }))).toBe(false)
    }
  })
})
