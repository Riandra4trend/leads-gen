const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const LOCAL_VALUE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?$/

const RELATIVE_UNITS: { unit: Intl.RelativeTimeFormatUnit; ms: number }[] = [
  { unit: 'year', ms: 365 * DAY },
  { unit: 'month', ms: 30 * DAY },
  { unit: 'week', ms: 7 * DAY },
  { unit: 'day', ms: DAY },
  { unit: 'hour', ms: HOUR },
  { unit: 'minute', ms: MINUTE },
]

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function localValueOf(date: Date): string {
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `${day}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function startOfLocalDay(time: number): number {
  const date = new Date(time)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

function isSameLocalYear(time: number, now: number): boolean {
  return new Date(time).getFullYear() === new Date(now).getFullYear()
}

export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

export function utcOffsetLabel(at: number = Date.now()): string {
  const offset = -new Date(at).getTimezoneOffset()
  const sign = offset < 0 ? '-' : '+'
  const minutes = Math.abs(offset)
  return `UTC${sign}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`
}

export function isDateTimeLocalValue(value: string): boolean {
  return LOCAL_VALUE.test(value) && !Number.isNaN(new Date(value).getTime())
}

export function toUtcIso(localValue: string): string {
  if (!isDateTimeLocalValue(localValue)) {
    throw new RangeError(`Not a local date and time: ${localValue}`)
  }
  return new Date(localValue).toISOString()
}

export function toDateTimeLocalValue(iso: string): string {
  return localValueOf(new Date(iso))
}

export function minScheduleLocal(now: number = Date.now()): string {
  return localValueOf(new Date(now + MINUTE))
}

export function localValueIn(minutes: number, now: number = Date.now()): string {
  return localValueOf(new Date(now + minutes * MINUTE))
}

export function localValueAtHour(
  daysAhead: number,
  hour: number,
  now: number = Date.now(),
): string {
  const date = new Date(now)
  date.setDate(date.getDate() + daysAhead)
  date.setHours(hour, 0, 0, 0)
  return localValueOf(date)
}

export function daysUntilWeekday(weekday: number, now: number = Date.now()): number {
  return (weekday - new Date(now).getDay() + 7) % 7 || 7
}

export function formatDateTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(new Date(iso))
}

export function formatUtcDateTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: 'UTC',
    timeZoneName: 'short',
  }).format(new Date(iso))
}

export function formatTime(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  }).format(new Date(iso))
}

export function formatShortDate(iso: string, now: number = Date.now()): string {
  const time = new Date(iso).getTime()
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: isSameLocalYear(time, now) ? undefined : 'numeric',
  }).format(time)
}

export function formatRelative(iso: string, now: number = Date.now()): string {
  const diff = new Date(iso).getTime() - now
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })
  const match = RELATIVE_UNITS.find(({ ms }) => Math.abs(diff) >= ms)
  if (!match) {
    return formatter.format(0, 'second')
  }
  return formatter.format(Math.round(diff / match.ms), match.unit)
}

export function formatDayHeading(iso: string, now: number = Date.now()): string {
  const time = new Date(iso).getTime()
  const days = Math.round((startOfLocalDay(now) - startOfLocalDay(time)) / DAY)
  if (days === 0) {
    return 'Today'
  }
  if (days === 1) {
    return 'Yesterday'
  }
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: isSameLocalYear(time, now) ? undefined : 'numeric',
  }).format(time)
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 ** 2) {
    return `${Math.round(bytes / 1024)} KB`
  }
  if (bytes < 1024 ** 3) {
    return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  }
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`
}
