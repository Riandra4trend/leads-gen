import type { Budget } from '../lib/budget'
import { errorMessage, legacy } from '../lib/errors'
import { fetchText } from '../lib/fetcher'
import type { ScrapeDeps } from './contacts'
import { decodeHtmlEntities } from './html-text'
import type { FounderSource } from './ports'
import { rustTrim } from './text'
import type { Founder } from './types'

export const YC_COMPANIES_BASE_URL = 'https://www.ycombinator.com/companies'
export const YC_PAGE_MAX_BYTES = 1024 * 1024
export const YC_PAGE_TIMEOUT_MS = 15_000

const DATA_PAGE = /\bdata-page\s*=\s*(?:"([^"]{0,1048576})"|'([^']{0,1048576})')/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function founderFrom(entry: unknown): Founder | null {
  if (!isRecord(entry) || typeof entry.full_name !== 'string') return null
  const fullName = rustTrim(entry.full_name)
  if (fullName === '') return null
  const title = typeof entry.title === 'string' ? rustTrim(entry.title) : ''
  return { full_name: fullName, title: title === '' ? null : title }
}

// The YC company page embeds an Inertia `data-page` JSON attribute; founders live at
// props.company.founders. An inactive founder has `is_active: false` (only the boolean counts).
export function extractFounders(html: string): Founder[] {
  const match = DATA_PAGE.exec(html)
  if (match === null) throw legacy.scraping('YC company page has no data-page payload')
  let page: unknown
  try {
    page = JSON.parse(decodeHtmlEntities(match[1] ?? match[2] ?? ''))
  } catch (error) {
    throw legacy.scraping(`invalid data-page json: ${errorMessage(error)}`)
  }
  const props = isRecord(page) ? page.props : undefined
  const company = isRecord(props) ? props.company : undefined
  const founders = isRecord(company) ? company.founders : undefined
  if (!Array.isArray(founders)) return []
  return founders
    .filter((entry) => !(isRecord(entry) && entry.is_active === false))
    .map(founderFrom)
    .filter((founder): founder is Founder => founder !== null)
}

export function ycFounderSource(deps: ScrapeDeps, budget: Budget): FounderSource {
  return {
    founders: async (startup) => {
      const url = `${YC_COMPANIES_BASE_URL}/${startup.slug}`
      const page = await fetchText(url, {
        fetch: deps.fetch,
        budget,
        random: deps.random,
        maxBytes: YC_PAGE_MAX_BYTES,
        maxRedirects: 1,
        timeoutMs: YC_PAGE_TIMEOUT_MS,
      })
      if (!page.ok) throw legacy.scraping(`cannot load ${url}: ${page.message}`)
      return extractFounders(page.text)
    },
  }
}
