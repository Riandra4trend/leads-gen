import { substituteSequential } from '../lib/template'
import { firstName } from './contacts'
import { rustTrim, splitWhitespace } from './text'
import type { Applicant, EmailTemplate, Founder, Highlight, HighlightMatch, Startup } from './types'

const CATEGORY_WEIGHT = 3
const ONE_LINER_WEIGHT = 2
const DESCRIPTION_WEIGHT = 1
const WORD_CHARACTER = /^[\p{Alphabetic}\p{N}]$/u

function codePointBefore(text: string, index: number): string {
  const last = text.charCodeAt(index - 1)
  if (last >= 0xdc00 && last <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2)
    if (high >= 0xd800 && high <= 0xdbff) return text.slice(index - 2, index)
  }
  return text.slice(index - 1, index)
}

function codePointAt(text: string, index: number): string {
  const code = text.codePointAt(index)
  return code === undefined ? '' : String.fromCodePoint(code)
}

// Whole-word match after lowercasing, allowing an `es` or `s` plural (Rust `contains_term`).
// Occurrences are visited without overlap, like Rust `match_indices`.
export function containsTerm(haystack: string, term: string): boolean {
  const needle = rustTrim(term).toLowerCase()
  if (needle === '') return false
  const text = haystack.toLowerCase()
  for (let from = 0; ;) {
    const index = text.indexOf(needle, from)
    if (index === -1) return false
    const beforeOk = index === 0 || !WORD_CHARACTER.test(codePointBefore(text, index))
    let rest = index + needle.length
    if (text.startsWith('es', rest)) rest += 2
    else if (text.startsWith('s', rest)) rest += 1
    const afterOk = rest >= text.length || !WORD_CHARACTER.test(codePointAt(text, rest))
    if (beforeOk && afterOk) return true
    from = index + needle.length
  }
}

export function scoreHighlight(highlight: Highlight, startup: Startup): HighlightMatch {
  const categories = [...startup.industries, ...startup.tags].join(' | ')
  const fields: [string, number][] = [
    [categories, CATEGORY_WEIGHT],
    [startup.one_liner, ONE_LINER_WEIGHT],
    [startup.description, DESCRIPTION_WEIGHT],
  ]
  let score = 0
  const matched: string[] = []
  for (const keyword of highlight.keywords) {
    const weights = fields
      .filter(([field]) => containsTerm(field, keyword))
      .map(([, weight]) => weight)
    if (weights.length > 0) {
      score += Math.max(...weights)
      matched.push(rustTrim(keyword))
    }
  }
  return { text: rustTrim(highlight.text), score, matched, pinned: highlight.pinned }
}

// Pinned highlights first (config order), then the relevant ones (score desc, then config order),
// then the rest (config order); the first `limit` win.
export function selectHighlights(
  highlights: readonly Highlight[],
  startup: Startup,
  limit: number,
): HighlightMatch[] {
  const scored = highlights
    .filter((highlight) => rustTrim(highlight.text) !== '')
    .map((highlight) => scoreHighlight(highlight, startup))
  const indexed = scored.map((match, index) => ({ match, index }))
  const pinned = indexed.filter(({ match }) => match.pinned)
  const relevant = indexed
    .filter(({ match }) => !match.pinned && match.score > 0)
    .sort((left, right) => right.match.score - left.match.score || left.index - right.index)
  const fallback = indexed.filter(({ match }) => !match.pinned && match.score === 0)
  return [...pinned, ...relevant, ...fallback].slice(0, limit).map(({ match }) => match)
}

export function renderBullets(selected: readonly HighlightMatch[]): string {
  return selected.map((highlight) => `- ${highlight.text}`).join('\n')
}

export function highlightsFor(applicant: Applicant, startup: Startup): HighlightMatch[] {
  return selectHighlights(applicant.highlights, startup, applicant.max_highlights)
}

function trimTrailingPunctuation(text: string): string {
  let end = text.length
  while (end > 0 && (text[end - 1] === '.' || text[end - 1] === '!')) end -= 1
  return text.slice(0, end)
}

export function oneLinerClause(startup: Startup): string {
  const oneLiner = rustTrim(trimTrailingPunctuation(rustTrim(startup.one_liner)))
  return oneLiner === '' ? '' : ` ("${oneLiner}")`
}

// The 12 outreach variables in Rust order; substitution is sequential, so the order matters.
export function templateVariables(
  startup: Startup,
  founder: Founder | null,
  applicant: Applicant,
): [string, string][] {
  const founderFirst = founder === null ? '' : firstName(founder)
  return [
    ['founder_first_name', founderFirst === '' ? 'there' : founderFirst],
    ['founder_name', founder === null ? `${startup.name} team` : founder.full_name],
    ['company_name', startup.name],
    ['industry', startup.industries.length > 0 ? startup.industries[0] : 'your space'],
    ['one_liner', rustTrim(startup.one_liner)],
    ['one_liner_clause', oneLinerClause(startup)],
    ['highlights', renderBullets(highlightsFor(applicant, startup))],
    ['batch', startup.batch],
    ['applicant_name', applicant.name],
    ['applicant_first_name', splitWhitespace(applicant.name)[0] ?? ''],
    ['applicant_email', applicant.email],
    ['portfolio', applicant.portfolio ?? ''],
  ]
}

export function renderOutreach(
  template: EmailTemplate,
  startup: Startup,
  founder: Founder | null,
  applicant: Applicant,
): { subject: string; body: string } {
  const variables = templateVariables(startup, founder, applicant)
  return {
    subject: substituteSequential(template.subject, variables),
    body: substituteSequential(template.body, variables),
  }
}

// The contact's founder, else the only founder when exactly one is known.
export function greetedFounder(
  contactFounder: Founder | null,
  founders: readonly Founder[],
): Founder | null {
  return contactFounder ?? (founders.length === 1 ? founders[0] : null)
}
