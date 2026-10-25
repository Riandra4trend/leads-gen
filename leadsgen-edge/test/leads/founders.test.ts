import { describe, expect, it } from 'vitest'
import { extractFounders, ycFounderSource } from '../../src/leads/founders'
import { createBudget, REQUEST_LIMITS } from '../../src/lib/budget'
import { fixedClock } from '../support/clock'
import { fakeFetch } from '../support/fake-fetch'
import { seededRandom } from '../support/random'
import companyPage from '../fixtures/leads/company_page.html?raw'
import { GRACE, rustStartup, ycPage } from './support'

function dataPage(json: string): string {
  return `<div data-page="${json.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></div>`
}

describe('YC founders (ported from leadsgen-infra/tests/adapters.rs)', () => {
  it('founders_are_parsed_from_yc_company_page', () => {
    expect(extractFounders(companyPage)).toEqual([
      { full_name: 'Grace Hopper', title: 'CEO' },
      { full_name: 'Alan Turing', title: 'CTO' },
    ])
  })
})

describe('founder extraction', () => {
  it('decodes attribute entities in one pass, so &amp;quot; stays &quot;', () => {
    const json = JSON.stringify({
      props: {
        company: { founders: [{ full_name: 'Grace &quot;Amazing&quot; Hopper', title: 'CEO' }] },
      },
    })
    expect(extractFounders(dataPage(json))).toEqual([
      { full_name: 'Grace &quot;Amazing&quot; Hopper', title: 'CEO' },
    ])
  })

  it('decodes numeric references and the single-quoted attribute form', () => {
    const html = `<div data-page='{"props":{"company":{"founders":[{"full_name":"Ren&#x27;e &#233;t&#xE9;","title":" "}]}}}'></div>`
    expect(extractFounders(html)).toEqual([{ full_name: "Ren'e été", title: null }])
  })

  it('keeps founders unless is_active is the boolean false, and trims names and titles', () => {
    const json = JSON.stringify({
      props: {
        company: {
          founders: [
            { full_name: '  Ada  ', title: '  CTO ', is_active: 'false' },
            { full_name: 'Gone', title: 'CEO', is_active: false },
            { full_name: '   ', title: 'CEO' },
            { full_name: 42 },
            'junk',
            { full_name: 'Lin', title: 7, is_active: null },
          ],
        },
      },
    })
    expect(extractFounders(dataPage(json))).toEqual([
      { full_name: 'Ada', title: 'CTO' },
      { full_name: 'Lin', title: null },
    ])
  })

  it('takes the first data-page attribute and tolerates a missing founders array', () => {
    const second = dataPage(
      JSON.stringify({ props: { company: { founders: [{ full_name: 'B' }] } } }),
    )
    const first = dataPage(JSON.stringify({ props: { company: { name: 'A' } } }))
    expect(extractFounders(first + second)).toEqual([])
  })

  it('fails like Rust when the payload is missing or not JSON', () => {
    expect(() => extractFounders('<div id="app"></div>')).toThrow(
      'scraping error: YC company page has no data-page payload',
    )
    expect(() => extractFounders('<div data-page="{oops"></div>')).toThrow(
      /^scraping error: invalid data-page json: /,
    )
  })

  it('fetches the YC page with one redirect hop and fails on a non-2xx answer', async () => {
    const clock = fixedClock(0)
    const fetcher = fakeFetch({
      'https://www.ycombinator.com/companies/alpha': {
        redirect: 'https://www.ycombinator.com/companies/alpha-labs',
      },
      'https://www.ycombinator.com/companies/alpha-labs': { body: ycPage([GRACE]) },
      'https://www.ycombinator.com/companies/beta': { status: 403, body: 'challenge' },
    })
    const budget = createBudget(REQUEST_LIMITS, clock)
    const source = ycFounderSource({ fetch: fetcher, random: seededRandom(1) }, budget)
    expect(await source.founders(rustStartup('alpha', null))).toEqual([GRACE])
    await expect(source.founders(rustStartup('beta', null))).rejects.toThrow(
      'scraping error: cannot load https://www.ycombinator.com/companies/beta: HTTP status 403 for url (https://www.ycombinator.com/companies/beta)',
    )
    expect(budget.left('fetches')).toBe(REQUEST_LIMITS.fetches - 3)
    expect(fetcher.calls[0].headers.accept).toBeUndefined()
    expect(fetcher.calls[0].headers['user-agent']).toMatch(/^Mozilla\/5\.0 /)
  })
})
