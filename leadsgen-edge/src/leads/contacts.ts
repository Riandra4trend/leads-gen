import type { BaseDeps } from '../deps'
import type { Budget } from '../lib/budget'
import { legacy } from '../lib/errors'
import { fetchText, type FetchTextResult } from '../lib/fetcher'
import { scanEmails } from './email-scan'
import { decodeCloudflareEmail, scanMarkup } from './html-text'
import type { ContactFinder } from './ports'
import { compareCodePoints, rustTrim, splitWhitespace } from './text'
import type { Contact, Founder, Startup } from './types'

export type ScrapeDeps = Pick<BaseDeps, 'fetch' | 'random'>

export const SITE_PAGE_MAX_BYTES = 512 * 1024
export const SITE_TIMEOUT_MS = 15_000
export const SUBPAGE_PATHS = ['/about', '/team', '/contact', '/about-us', '/company'] as const

const ACCEPT_HTML = 'text/html,application/xhtml+xml'
const IGNORED_SUFFIXES = ['.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.avif', '.css', '.js']
const IGNORED_FRAGMENTS = [
  'noreply',
  'no-reply',
  'donotreply',
  'example.com',
  'sentry',
  'wixpress',
  '@2x',
  'domain.com',
  'email.com',
  'yourname',
]
const UNSUITABLE_ROLE_SCORE = 5
const FOUNDER_SCORE = 100

function isPlausibleEmail(email: string): boolean {
  return (
    !IGNORED_SUFFIXES.some((suffix) => email.endsWith(suffix)) &&
    !IGNORED_FRAGMENTS.some((fragment) => email.includes(fragment)) &&
    email.length <= 254
  )
}

function normalizedEmail(match: string): string {
  return match.toLowerCase().replace(/\.+$/, '')
}

export function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort(compareCodePoints)
}

// Sources in Rust order: mailto hrefs, Cloudflare-obfuscated addresses, then the raw source text.
// Each mailto or Cloudflare candidate is scanned again (so `mailto:a@x.com,b@y.com` yields both);
// re-scanning a raw-text match would only return the match itself, so that step is skipped.
export function extractEmails(html: string): string[] {
  const candidates: string[] = []
  if (/mailto:/i.test(html) || html.includes('data-cfemail')) {
    const markup = scanMarkup(html)
    for (const href of markup.mailtoHrefs) {
      candidates.push(href.slice(7).split('?')[0].replaceAll('%40', '@'))
    }
    for (const value of markup.cfemails) {
      const decoded = decodeCloudflareEmail(value)
      if (decoded !== null) candidates.push(decoded)
    }
  }
  const matches = [...candidates.flatMap((candidate) => scanEmails(candidate)), ...scanEmails(html)]
  return sortedUnique(matches.map(normalizedEmail).filter(isPlausibleEmail))
}

export function firstName(founder: Founder): string {
  return splitWhitespace(founder.full_name)[0] ?? ''
}

export function lastName(founder: Founder): string | null {
  const tokens = splitWhitespace(founder.full_name)
  return tokens.length >= 2 ? tokens[tokens.length - 1] : null
}

function normalizedName(name: string): string {
  return name.replace(/[^A-Za-z0-9]/g, '').toLowerCase()
}

function matchingFounder(localPart: string, founders: readonly Founder[]): Founder | null {
  const compactLocal = normalizedName(localPart)
  return (
    founders.find((founder) => {
      const first = normalizedName(firstName(founder))
      const last = normalizedName(lastName(founder) ?? '')
      const candidates = [
        first,
        last,
        `${first}${last}`,
        `${first.slice(0, 1)}${last}`,
        `${first}${last.slice(0, 1)}`,
      ]
      return candidates.some((candidate) => candidate.length >= 2 && candidate === compactLocal)
    }) ?? null
  )
}

const ROLE_SCORES: Readonly<Record<string, number>> = {
  founder: 80,
  founders: 80,
  ceo: 80,
  cto: 80,
  cofounder: 80,
  'co-founder': 80,
  hello: 60,
  hi: 60,
  hey: 60,
  team: 60,
  jobs: 55,
  careers: 55,
  hiring: 55,
  work: 55,
  contact: 50,
  info: 30,
  sales: 30,
  support: UNSUITABLE_ROLE_SCORE,
  help: UNSUITABLE_ROLE_SCORE,
  privacy: UNSUITABLE_ROLE_SCORE,
  legal: UNSUITABLE_ROLE_SCORE,
  security: UNSUITABLE_ROLE_SCORE,
  press: UNSUITABLE_ROLE_SCORE,
  abuse: UNSUITABLE_ROLE_SCORE,
  billing: UNSUITABLE_ROLE_SCORE,
  dpo: UNSUITABLE_ROLE_SCORE,
  compliance: UNSUITABLE_ROLE_SCORE,
  media: UNSUITABLE_ROLE_SCORE,
  marketing: UNSUITABLE_ROLE_SCORE,
}

function roleScore(localPart: string): number {
  return Object.hasOwn(ROLE_SCORES, localPart) ? ROLE_SCORES[localPart] : 40
}

function domainAllowed(email: string, allowedDomains: ReadonlySet<string>): boolean {
  const at = email.lastIndexOf('@')
  if (at === -1) return false
  const domain = email.slice(at + 1)
  for (const allowed of allowedDomains) {
    if (domain === allowed || domain.endsWith(`.${allowed}`)) return true
  }
  return false
}

// Highest score wins (a founder's address scores 100); a tie goes to the smallest address.
export function chooseContact(
  emails: Iterable<string>,
  allowedDomains: ReadonlySet<string>,
  founders: readonly Founder[],
): Contact | null {
  let best: { score: number; email: string; founder: Founder | null } | null = null
  for (const email of emails) {
    if (!domainAllowed(email, allowedDomains)) continue
    const at = email.indexOf('@')
    if (at === -1) continue
    const localPart = email.slice(0, at)
    const founder = matchingFounder(localPart, founders)
    const score = founder !== null ? FOUNDER_SCORE : roleScore(localPart)
    if (score <= UNSUITABLE_ROLE_SCORE) continue
    if (
      best === null ||
      score > best.score ||
      (score === best.score && compareCodePoints(email, best.email) < 0)
    ) {
      best = { score, email, founder }
    }
  }
  return best === null ? null : { email: best.email, founder: best.founder, origin: 'scraped' }
}

export function guessContact(domain: string, founders: readonly Founder[]): Contact | null {
  for (const founder of founders) {
    const first = normalizedName(firstName(founder))
    if (first.length >= 2) return { email: `${first}@${domain}`, founder, origin: 'guessed' }
  }
  return null
}

export function parseWebsite(website: string): URL | null {
  const trimmed = rustTrim(website)
  const withScheme =
    trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`
  try {
    return new URL(withScheme)
  } catch {
    return null
  }
}

export function bareHost(host: string): string {
  let bare = host
  while (bare.startsWith('www.')) bare = bare.slice(4)
  return bare.toLowerCase()
}

type LoadedPage = Extract<FetchTextResult, { ok: true }>

function loadPage(deps: ScrapeDeps, budget: Budget, url: string, maxRedirects: number) {
  return fetchText(url, {
    fetch: deps.fetch,
    budget,
    random: deps.random,
    accept: ACCEPT_HTML,
    maxBytes: SITE_PAGE_MAX_BYTES,
    maxRedirects,
    timeoutMs: SITE_TIMEOUT_MS,
  })
}

// The base page (2 redirect hops) loads first, possibly while the founders request runs; the five
// sub-pages (1 hop each) then load in parallel against the base page's final URL, so an apex-to-www
// redirect is not paid again per sub-page. At most 3 + 5 x 2 = 13 fetches.
export function websiteContactFinder(deps: ScrapeDeps, budget: Budget): ContactFinder {
  const basePages = new Map<string, Promise<FetchTextResult>>()
  const baseOf = (startup: Startup): URL | null =>
    startup.website === null ? null : parseWebsite(startup.website)
  const loadBase = (base: URL): Promise<FetchTextResult> => {
    const pending = basePages.get(base.href) ?? loadPage(deps, budget, base.href, 2)
    basePages.set(base.href, pending)
    return pending
  }

  return {
    prefetch: (startup) => {
      const base = baseOf(startup)
      if (base !== null && bareHost(base.hostname) !== '') loadBase(base).catch(() => undefined)
    },
    find: async (startup, founders) => {
      const base = baseOf(startup)
      if (base === null) return null
      const domain = bareHost(base.hostname)
      if (domain === '') return null

      const basePage = await loadBase(base)
      const subpageBase = basePage.ok ? new URL(basePage.finalUrl) : base
      const subpages = await Promise.all(
        SUBPAGE_PATHS.map((path) => loadPage(deps, budget, new URL(path, subpageBase).href, 1)),
      )
      const pages = [basePage, ...subpages].filter((page): page is LoadedPage => page.ok)
      if (pages.length === 0) throw legacy.scraping(`${base.href} is unreachable`)

      const allowedDomains = new Set([
        domain,
        ...pages.map((page) => bareHost(new URL(page.finalUrl).hostname)),
      ])
      const emails = sortedUnique(pages.flatMap((page) => extractEmails(page.text)))
      return chooseContact(emails, allowedDomains, founders) ?? guessContact(domain, founders)
    },
  }
}
