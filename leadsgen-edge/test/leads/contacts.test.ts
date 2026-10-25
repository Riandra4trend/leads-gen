import { describe, expect, it } from 'vitest'
import {
  bareHost,
  chooseContact,
  extractEmails,
  guessContact,
  parseWebsite,
  SITE_PAGE_MAX_BYTES,
  websiteContactFinder,
} from '../../src/leads/contacts'
import { decodeCloudflareEmail } from '../../src/leads/html-text'
import type { Founder } from '../../src/leads/types'
import { createBudget, REQUEST_LIMITS } from '../../src/lib/budget'
import { fixedClock } from '../support/clock'
import { fakeFetch, type FakeRouteSpec } from '../support/fake-fetch'
import { seededRandom } from '../support/random'
import websiteHtml from '../fixtures/leads/website.html?raw'
import { rustStartup } from './support'

const FOUNDERS: Founder[] = [
  { full_name: 'Grace Hopper', title: 'CEO' },
  { full_name: 'Alan Turing', title: 'CTO' },
]
const LEDGERLY = new Set(['ledgerly.ai'])

describe('website contacts (ported from leadsgen-infra/tests/adapters.rs)', () => {
  it('emails_are_extracted_from_mailto_text_and_cloudflare', () => {
    const emails = extractEmails(websiteHtml)
    expect(emails).toContain('grace@ledgerly.ai')
    expect(emails).toContain('support@ledgerly.ai')
    expect(emails).toContain('hello@ledgerly.ai')
    expect(emails).toContain('investor@othercorp.com')
    expect(emails.some((email) => email.endsWith('.png'))).toBe(false)
    expect(emails.some((email) => email.includes('noreply'))).toBe(false)
    expect(emails).toEqual([
      'grace@ledgerly.ai',
      'hello@ledgerly.ai',
      'investor@othercorp.com',
      'support@ledgerly.ai',
    ])
  })

  it('cloudflare_obfuscation_is_decoded', () => {
    expect(decodeCloudflareEmail('2a424f4646456a464f4e4d4f584653044b43')).toBe('hello@ledgerly.ai')
    expect(decodeCloudflareEmail('zz')).toBeNull()
  })

  it('founder_email_beats_role_and_foreign_domains', () => {
    const contact = chooseContact(extractEmails(websiteHtml), LEDGERLY, FOUNDERS)
    expect(contact).toEqual({
      email: 'grace@ledgerly.ai',
      founder: { full_name: 'Grace Hopper', title: 'CEO' },
      origin: 'scraped',
    })
    expect(chooseContact(['support@ledgerly.ai', 'hello@ledgerly.ai'], LEDGERLY, [])?.email).toBe(
      'hello@ledgerly.ai',
    )
    expect(
      chooseContact(['support@ledgerly.ai', 'privacy@ledgerly.ai'], LEDGERLY, FOUNDERS),
    ).toBeNull()
    expect(chooseContact(['investor@othercorp.com'], LEDGERLY, FOUNDERS)).toBeNull()
  })

  it('guessed_contact_uses_first_founder', () => {
    expect(guessContact('ledgerly.ai', FOUNDERS)).toEqual({
      email: 'grace@ledgerly.ai',
      founder: FOUNDERS[0],
      origin: 'guessed',
    })
    expect(guessContact('ledgerly.ai', [])).toBeNull()
  })
})

describe('email extraction details', () => {
  it('decodes entities in a mailto href, including &#64; and &#x40;', () => {
    expect(extractEmails('<a href="mailto:jane&#64;acme.ai">x</a>')).toEqual(['jane@acme.ai'])
    expect(extractEmails("<A HREF='mailto:ops&#x40;acme.ai?cc=x'>x</A>")).toEqual(['ops@acme.ai'])
    expect(extractEmails('<a href=mailto:li%40acme.ai>x</a>')).toEqual(['li@acme.ai'])
  })

  it('accepts only the exact mailto: and MAILTO: prefixes', () => {
    expect(extractEmails('<a href="MAILTO:up%40acme.ai">x</a>')).toEqual(['up@acme.ai'])
    expect(extractEmails('<a href="Mailto:mixed%40acme.ai">x</a>')).toEqual([])
    expect(extractEmails('<a href="mailto:a%40x.com,b%40y.com">x</a>')).toEqual([
      'a@x.com',
      'b@y.com',
    ])
  })

  it('reads data-cfemail on any element and skips undecodable values', () => {
    const html =
      '<span data-cfemail="2a424f4646456a464f4e4d4f584653044b43"></span><b data-cfemail="2a4"></b>'
    expect(extractEmails(html)).toEqual(['hello@ledgerly.ai'])
  })

  it('ignores mailto links inside comments and scripts but scans their raw text', () => {
    const html =
      '<!-- <a href="mailto:hidden%40acme.ai"> --><script>var a = "<a href=\'mailto:js%40acme.ai\'>"</script>'
    expect(extractEmails(html)).toEqual([])
    expect(extractEmails('<script>contact("team@acme.ai")</script>')).toEqual(['team@acme.ai'])
  })

  it('applies the suffix, fragment and length filters after lowercasing', () => {
    const html = 'Logo@2X.PNG Sentry@acme.ai info@Example.com real@ACME.ai'
    expect(extractEmails(html)).toEqual(['real@acme.ai'])
  })

  it('decodes Cloudflare emails strictly', () => {
    expect(decodeCloudflareEmail('')).toBeNull()
    expect(decodeCloudflareEmail('2a')).toBe('')
    expect(decodeCloudflareEmail('2a4')).toBeNull()
    expect(decodeCloudflareEmail('00ff')).toBeNull()
  })
})

describe('contact ranking details', () => {
  it('matches founders by first, last and initials, and allows subdomains', () => {
    const founders: Founder[] = [{ full_name: 'Grace Brewster Hopper', title: null }]
    for (const local of ['grace', 'hopper', 'gracehopper', 'ghopper', 'graceh', 'grace.hopper']) {
      expect(chooseContact([`${local}@mail.ledgerly.ai`], LEDGERLY, founders)?.founder).toEqual(
        founders[0],
      )
    }
    expect(chooseContact(['g@ledgerly.ai'], LEDGERLY, founders)?.founder).toBeNull()
    expect(chooseContact(['x@notledgerly.ai'], LEDGERLY, founders)).toBeNull()
  })

  it('breaks score ties with the smallest address whatever the input order', () => {
    expect(chooseContact(['zed@ledgerly.ai', 'amy@ledgerly.ai'], LEDGERLY, [])?.email).toBe(
      'amy@ledgerly.ai',
    )
    expect(chooseContact(['team@ledgerly.ai', 'ceo@ledgerly.ai'], LEDGERLY, [])?.email).toBe(
      'ceo@ledgerly.ai',
    )
  })

  it('derives the site and its bare domain like Rust', () => {
    expect(parseWebsite(' ledgerly.ai ')?.href).toBe('https://ledgerly.ai/')
    expect(parseWebsite('http://ledgerly.ai/x?y')?.href).toBe('http://ledgerly.ai/x?y')
    expect(parseWebsite('https://exa mple.com')).toBeNull()
    expect(bareHost('www.www.ledgerly.ai')).toBe('ledgerly.ai')
  })
})

function routesFor(
  pages: Record<string, FakeRouteSpec>,
  base: string,
): Record<string, FakeRouteSpec> {
  const routes: Record<string, FakeRouteSpec> = {}
  for (const path of ['/about', '/team', '/contact', '/about-us', '/company']) {
    routes[new URL(path, base).href] = { status: 404 }
  }
  return { ...routes, ...pages }
}

describe('websiteContactFinder', () => {
  function finder(routes: Record<string, FakeRouteSpec>) {
    const fetcher = fakeFetch(routes)
    const budget = createBudget(REQUEST_LIMITS, fixedClock(0))
    return {
      fetcher,
      budget,
      finder: websiteContactFinder({ fetch: fetcher, random: seededRandom(3) }, budget),
    }
  }

  it('follows an apex-to-www redirect once and resolves sub-pages against the final URL', async () => {
    const { fetcher, finder: contacts } = finder(
      routesFor(
        {
          'https://ledgerly.ai/': { redirect: 'https://www.ledgerly.ai/' },
          'https://www.ledgerly.ai/': { body: 'nothing here' },
          'https://www.ledgerly.ai/team': { body: 'grace@ledgerly.ai' },
        },
        'https://www.ledgerly.ai/',
      ),
    )
    const contact = await contacts.find(rustStartup('ledgerly', 'https://ledgerly.ai'), FOUNDERS)
    expect(contact).toEqual({ email: 'grace@ledgerly.ai', founder: FOUNDERS[0], origin: 'scraped' })
    expect(fetcher.calls.map((call) => call.url)).toEqual([
      'https://ledgerly.ai/',
      'https://www.ledgerly.ai/',
      'https://www.ledgerly.ai/about',
      'https://www.ledgerly.ai/team',
      'https://www.ledgerly.ai/contact',
      'https://www.ledgerly.ai/about-us',
      'https://www.ledgerly.ai/company',
    ])
    expect(fetcher.calls[0].headers.accept).toBe('text/html,application/xhtml+xml')
  })

  it('allows addresses on the final host of a page', async () => {
    const { finder: contacts } = finder(
      routesFor(
        {
          'https://ledgerly.ai/': { redirect: 'https://ledgerly.com/' },
          'https://ledgerly.com/': { body: 'hello@ledgerly.com' },
        },
        'https://ledgerly.com/',
      ),
    )
    const contact = await contacts.find(rustStartup('ledgerly', 'https://ledgerly.ai'), [])
    expect(contact?.email).toBe('hello@ledgerly.com')
  })

  it('guesses from the first founder when pages load but name nobody', async () => {
    const { finder: contacts } = finder(
      routesFor(
        { 'https://ledgerly.ai/': { body: 'support@ledgerly.ai' } },
        'https://ledgerly.ai/',
      ),
    )
    expect(await contacts.find(rustStartup('ledgerly', 'https://ledgerly.ai'), FOUNDERS)).toEqual({
      email: 'grace@ledgerly.ai',
      founder: FOUNDERS[0],
      origin: 'guessed',
    })
  })

  it('throws (and so never guesses) when no page loads', async () => {
    const { finder: contacts } = finder(
      routesFor(
        { 'https://ledgerly.ai/': { error: 'connection refused' } },
        'https://ledgerly.ai/',
      ),
    )
    await expect(
      contacts.find(rustStartup('ledgerly', 'https://ledgerly.ai'), FOUNDERS),
    ).rejects.toThrow('scraping error: https://ledgerly.ai/ is unreachable')
  })

  it('reads at most 512 KiB of a site page', async () => {
    const big = 'x'.repeat(SITE_PAGE_MAX_BYTES) + ' late@ledgerly.ai'
    const { finder: contacts } = finder(
      routesFor({ 'https://ledgerly.ai/': { body: big } }, 'https://ledgerly.ai/'),
    )
    expect(await contacts.find(rustStartup('ledgerly', 'https://ledgerly.ai'), [])).toBeNull()
  })

  it('returns null for a website that does not parse, and refuses private targets', async () => {
    const { fetcher, finder: contacts } = finder({})
    expect(await contacts.find(rustStartup('x', 'https://exa mple.com'), FOUNDERS)).toBeNull()
    await expect(contacts.find(rustStartup('x', 'http://127.0.0.1'), FOUNDERS)).rejects.toThrow(
      'scraping error: http://127.0.0.1/ is unreachable',
    )
    expect(fetcher.calls).toEqual([])
  })

  it('shares one base page between prefetch and find', async () => {
    const { fetcher, finder: contacts } = finder(
      routesFor({ 'https://ledgerly.ai/': { body: 'hello@ledgerly.ai' } }, 'https://ledgerly.ai/'),
    )
    const startup = rustStartup('ledgerly', 'https://ledgerly.ai')
    contacts.prefetch?.(startup)
    await contacts.find(startup, [])
    expect(fetcher.count('https://ledgerly.ai/')).toBe(1)
    expect(fetcher.calls).toHaveLength(6)
  })
})
