import { describe, expect, it } from 'vitest'
import {
  containsTerm,
  oneLinerClause,
  renderOutreach,
  selectHighlights,
  templateVariables,
} from '../../src/leads/personalization'
import type { Applicant, Highlight, Startup } from '../../src/leads/types'
import { rustStartup } from './support'

function highlight(text: string, keywords: string[], pinned = false): Highlight {
  return { text, keywords, pinned }
}

function library(): Highlight[] {
  return [
    highlight('scraping', ['scraping', 'data', 'infrastructure']),
    highlight('workflows', ['legal', 'compliance', 'documents', 'workflow']),
    highlight('agents', ['ai', 'agent', 'llm']),
    highlight('edtech', ['education', 'students']),
    highlight('community', ['community']),
  ]
}

function neomatter(
  industries: string[],
  tags: string[],
  oneLiner: string,
  description: string,
): Startup {
  return {
    slug: 'neomatter',
    name: 'Neomatter',
    website: null,
    batch: 'Fall 2026',
    team_size: 2,
    industries,
    one_liner: oneLiner,
    tags,
    description,
  }
}

function applicant(overrides: Partial<Applicant> = {}): Applicant {
  return {
    name: 'Ada Lovelace',
    email: 'ada@example.dev',
    portfolio: null,
    highlights: [],
    max_highlights: 3,
    ...overrides,
  }
}

describe('personalization (ported from leadsgen-core/tests/personalization.rs)', () => {
  it('terms_match_on_word_boundaries_and_plurals', () => {
    expect(containsTerm('AI that works for in-house legal teams', 'ai')).toBe(true)
    expect(containsTerm('Next-generation agent operating system', 'agent')).toBe(true)
    expect(containsTerm('autonomous agents for ops', 'agent')).toBe(true)
    expect(containsTerm('B2B | Legal', 'legal')).toBe(true)
    expect(containsTerm('email marketing', 'ai')).toBe(false)
    expect(containsTerm('paralegal software', 'legal')).toBe(false)
    expect(containsTerm('anything', '  ')).toBe(false)
  })

  it('most_relevant_highlights_win_for_each_startup', () => {
    const legal = neomatter(
      ['B2B', 'Legal'],
      ['Legal', 'Artificial Intelligence'],
      'AI that works for in-house legal teams',
      'We automate contract review and compliance documents.',
    )
    const picked = selectHighlights(library(), legal, 3)
    expect(picked.map((item) => item.text)).toEqual(['workflows', 'agents', 'scraping'])
    expect(picked[0].matched).toEqual(['legal', 'compliance', 'documents'])
    expect(picked[2].score).toBe(0)

    const edtech = neomatter(['Education'], ['EdTech'], 'Tutoring for students', '')
    expect(selectHighlights(library(), edtech, 2)[0].text).toBe('edtech')
  })

  it('pinned_highlights_always_lead_and_limit_is_respected', () => {
    const highlights = library()
    highlights[4].pinned = true
    const legal = neomatter(['Legal'], [], 'Legal AI', '')
    expect(selectHighlights(highlights, legal, 2).map((item) => item.text)).toEqual([
      'community',
      'workflows',
    ])
  })

  it('highlights_variable_renders_bullets_in_template', () => {
    const target = neomatter(['Education'], [], 'AI tutors for students', '')
    const rendered = renderOutreach(
      { subject: 's', body: 'Proof:\n{{highlights}}' },
      target,
      null,
      applicant({ highlights: library(), max_highlights: 2 }),
    )
    expect(rendered.body).toBe('Proof:\n- edtech\n- agents')
  })
})

describe('personalization edge cases', () => {
  it('visits occurrences without overlap and tries `es` before `s`', () => {
    expect(containsTerm('classes', 'class')).toBe(true)
    expect(containsTerm('bosses', 'boss')).toBe(true)
    expect(containsTerm('gases', 'ga')).toBe(false)
    expect(containsTerm('aiai ai', 'ai')).toBe(true)
    expect(containsTerm('aiai', 'ai')).toBe(false)
    expect(containsTerm('ÉCOLE numérique', 'école')).toBe(true)
    expect(containsTerm('l_ai', 'ai')).toBe(true)
    expect(containsTerm('ai2', 'ai')).toBe(false)
  })

  it('treats any Unicode letter or number as a word character', () => {
    expect(containsTerm('éai', 'ai')).toBe(false)
    expect(containsTerm('٣ai', 'ai')).toBe(false)
    expect(containsTerm('𝔄ai', 'ai')).toBe(false)
    expect(containsTerm('—ai—', 'ai')).toBe(true)
  })

  it('scores each keyword once at its best weight, counting duplicates', () => {
    const startup = neomatter(['Legal'], [], 'legal for legal teams', 'legal docs')
    const [match] = selectHighlights(
      [highlight(' text ', [' Legal ', 'legal', 'nope'])],
      startup,
      1,
    )
    expect(match).toEqual({ text: 'text', score: 6, matched: ['Legal', 'legal'], pinned: false })
  })

  it('drops blank highlights before indexing and honors a limit of 0', () => {
    const startup = neomatter(['Legal'], [], '', '')
    const highlights = [highlight('  ', ['legal']), highlight('b', []), highlight('a', ['legal'])]
    expect(selectHighlights(highlights, startup, 5).map((item) => item.text)).toEqual(['a', 'b'])
    expect(selectHighlights(highlights, startup, 0)).toEqual([])
  })

  it('renders the 12 variables in Rust order with their fallbacks', () => {
    const startup = { ...rustStartup('alpha', null), industries: [], one_liner: ' Fast!!. ' }
    const variables = templateVariables(startup, null, applicant({ name: '', portfolio: null }))
    expect(variables.map(([key]) => key)).toEqual([
      'founder_first_name',
      'founder_name',
      'company_name',
      'industry',
      'one_liner',
      'one_liner_clause',
      'highlights',
      'batch',
      'applicant_name',
      'applicant_first_name',
      'applicant_email',
      'portfolio',
    ])
    expect(Object.fromEntries(variables)).toEqual({
      founder_first_name: 'there',
      founder_name: 'alpha Inc team',
      company_name: 'alpha Inc',
      industry: 'your space',
      one_liner: 'Fast!!.',
      one_liner_clause: ' ("Fast")',
      highlights: '',
      batch: 'Winter 2024',
      applicant_name: '',
      applicant_first_name: '',
      applicant_email: 'ada@example.dev',
      portfolio: '',
    })
  })

  it('substitutes sequentially, so a value naming a later variable expands', () => {
    const startup = { ...rustStartup('alpha', null), name: 'Acme {{batch}}' }
    const rendered = renderOutreach(
      { subject: '{{company_name}}', body: '{{  company_name  }} {{ company_name }}' },
      startup,
      { full_name: 'Grace Brewster Hopper', title: null },
      applicant(),
    )
    expect(rendered.subject).toBe('Acme Winter 2024')
    expect(rendered.body).toBe('{{  company_name  }} Acme Winter 2024')
  })

  it('keeps an empty first industry and builds the one-liner clause like Rust', () => {
    expect(
      templateVariables({ ...rustStartup('a', null), industries: [''] }, null, applicant())[3],
    ).toEqual(['industry', ''])
    expect(oneLinerClause({ ...rustStartup('a', null), one_liner: '  ...!  ' })).toBe('')
    expect(oneLinerClause({ ...rustStartup('a', null), one_liner: 'Payments. ' })).toBe(
      ' ("Payments")',
    )
  })
})
