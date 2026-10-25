import type { TActivity } from '@/apis/activity'
import type { TSessionUser } from '@/apis/settings'
import { formatDayHeading, toDateTimeLocalValue } from '@/libs/datetime'

export type TActivityDay = { key: string; heading: string; items: TActivity[] }

export type TActivityPerson = { id: string; label: string }

export function groupByDay(items: readonly TActivity[], now: number = Date.now()): TActivityDay[] {
  const days: TActivityDay[] = []
  for (const item of items) {
    const key = toDateTimeLocalValue(item.at).slice(0, 10)
    const last = days[days.length - 1]
    if (last && last.key === key) {
      last.items.push(item)
    } else {
      days.push({ key, heading: formatDayHeading(item.at, now), items: [item] })
    }
  }
  return days
}

function personLabel(user: { email: string; name: string | null }): string {
  return user.name || user.email
}

export function activityPeople(
  items: readonly TActivity[],
  me: TSessionUser | undefined,
  selected: string | undefined,
): TActivityPerson[] {
  const people = new Map<string, string>()
  if (me) {
    people.set(me.id, `${personLabel(me)} (you)`)
  }
  for (const item of items) {
    if (item.actor_type === 'user' && item.actor && !people.has(item.actor.id)) {
      people.set(item.actor.id, personLabel(item.actor))
    }
  }
  if (selected && !people.has(selected)) {
    people.set(selected, 'Selected person')
  }
  return [...people].map(([id, label]) => ({ id, label }))
}

export function actorName(item: TActivity): string {
  if (item.actor_type === 'system') {
    return 'Leads Gen'
  }
  if (item.actor_type === 'webhook') {
    return 'Resend'
  }
  return item.actor ? personLabel(item.actor) : 'A former user'
}

// A deleted campaign, template or identity has nothing left to open.
export function subjectRemoved(item: Pick<TActivity, 'action'>): boolean {
  return /[._]deleted$/.test(item.action)
}

export function initialsOf(name: string): string {
  const parts = name
    .replace(/@.*$/, '')
    .split(/[\s._-]+/)
    .filter((part) => part !== '')
  const letters = parts.length > 1 ? `${parts[0][0]}${parts[1][0]}` : (parts[0] ?? '?').slice(0, 2)
  return letters.toUpperCase()
}
