import { describe, expect, it } from 'vitest'
import { createBudget } from '../../src/lib/budget'
import {
  fetchText,
  isPublicHttpUrl,
  USER_AGENTS,
  type FetchTextOptions,
} from '../../src/lib/fetcher'
import { fixedClock } from '../support/clock'
import { fakeFetch, type FakeFetch } from '../support/fake-fetch'
import { seededRandom } from '../support/random'

function budget(fetches = 40) {
  return createBudget(
    { fetches, storage: 40, sends: 1, cpu: 16, deadlineMs: 60_000 },
    fixedClock(0),
  )
}

function options(fetcher: FakeFetch, overrides: Partial<FetchTextOptions> = {}): FetchTextOptions {
  return {
    fetch: fetcher,
    budget: budget(),
    random: seededRandom(7),
    maxBytes: 512 * 1024,
    maxRedirects: 2,
    timeoutMs: 5000,
    ...overrides,
  }
}

describe('SSRF guard', () => {
  const blocked = [
    'ftp://example.com/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'http://user:pass@example.com/',
    'http://user@example.com/',
    'http://example.com:8080/',
    'https://example.com:8443/',
    'http://localhost/',
    'http://LOCALHOST./',
    'http://api.localhost/',
    'http://printer.local/',
    'http://0.0.0.0/',
    'http://10.1.2.3/',
    'http://100.64.0.1/',
    'http://100.127.255.255/',
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.0.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://172.16.0.1/',
    'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://[::1]/',
    'http://[::]/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
    'http://[fe80::1]/',
    'http://[febf::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[::ffff:192.168.0.1]/',
  ]
  const allowed = [
    'https://example.com/',
    'http://example.com:80/',
    'https://example.com:443/',
    'http://example.com:443/',
    'https://www.ycombinator.com/companies/acme',
    'http://8.8.8.8/',
    'http://100.128.0.1/',
    'http://172.32.0.1/',
    'http://[2606:4700:4700::1111]/',
    'http://[::ffff:8.8.8.8]/',
  ]

  it.each(blocked)('blocks %s', (url) => {
    expect(isPublicHttpUrl(new URL(url))).toBe(false)
  })

  it.each(allowed)('allows %s', (url) => {
    expect(isPublicHttpUrl(new URL(url))).toBe(true)
  })

  it('refuses a blocked first URL without spending budget or fetching', async () => {
    const fetcher = fakeFetch({})
    const opts = options(fetcher)
    const result = await fetchText('http://127.0.0.1/admin', opts)
    expect(result).toMatchObject({ ok: false, reason: 'blocked_url' })
    expect(fetcher.calls).toHaveLength(0)
    expect(opts.budget.left('fetches')).toBe(40)
  })

  it('refuses a redirect to a private literal', async () => {
    const fetcher = fakeFetch({
      'https://startup.example/': { redirect: 'http://169.254.169.254/latest/meta-data/' },
    })
    const result = await fetchText('https://startup.example/', options(fetcher))
    expect(result).toMatchObject({
      ok: false,
      reason: 'blocked_url',
      finalUrl: 'http://169.254.169.254/latest/meta-data/',
    })
    expect(fetcher.calls.map((call) => call.url)).toEqual(['https://startup.example/'])
  })
})

describe('fetchText', () => {
  it('follows relative redirects manually and charges every hop', async () => {
    const fetcher = fakeFetch({
      'https://acme.example/': { redirect: '/home', status: 301 },
      'https://acme.example/home': { redirect: 'https://www.acme.example/', status: 308 },
      'https://www.acme.example/': {
        body: '<p>hello</p>',
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      },
    })
    const opts = options(fetcher)
    const result = await fetchText('https://acme.example/', opts)
    expect(result).toEqual({
      ok: true,
      status: 200,
      finalUrl: 'https://www.acme.example/',
      contentType: 'text/html; charset=utf-8',
      text: '<p>hello</p>',
      truncated: false,
    })
    expect(opts.budget.left('fetches')).toBe(37)
  })

  it('stops after the redirect limit', async () => {
    const fetcher = fakeFetch({
      'https://a.example/': { redirect: 'https://b.example/' },
      'https://b.example/': { redirect: 'https://c.example/' },
    })
    const result = await fetchText('https://a.example/', options(fetcher, { maxRedirects: 1 }))
    expect(result).toMatchObject({ ok: false, reason: 'redirect_limit' })
    expect(fetcher.calls).toHaveLength(2)
  })

  it('stops a redirect loop at the first revisited URL', async () => {
    const fetcher = fakeFetch({
      'https://a.example/': { redirect: 'https://b.example/' },
      'https://b.example/': { redirect: 'https://a.example/' },
    })
    const result = await fetchText('https://a.example/', options(fetcher, { maxRedirects: 5 }))
    expect(result).toMatchObject({ ok: false, reason: 'redirect_limit' })
    expect(fetcher.calls).toHaveLength(2)
  })

  it('never exceeds the budget, even inside a redirect chain', async () => {
    const fetcher = fakeFetch({
      'https://a.example/': { redirect: 'https://b.example/' },
      'https://b.example/': { body: 'unreachable' },
    })
    const opts = options(fetcher, { budget: budget(1) })
    const result = await fetchText('https://a.example/', opts)
    expect(result).toMatchObject({ ok: false, reason: 'budget' })
    expect(fetcher.calls).toHaveLength(1)
    expect(opts.budget.left('fetches')).toBe(0)
  })

  it('caps the body at maxBytes and marks it truncated', async () => {
    const big = 'a'.repeat(600 * 1024)
    const fetcher = fakeFetch({ 'https://big.example/': { body: big } })
    const result = await fetchText('https://big.example/', options(fetcher))
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.text.length).toBe(512 * 1024)
      expect(result.truncated).toBe(true)
    }
  })

  it('times out across the whole chain', async () => {
    const fetcher = fakeFetch({ 'https://slow.example/': { hang: true } })
    const result = await fetchText('https://slow.example/', options(fetcher, { timeoutMs: 50 }))
    expect(result).toMatchObject({ ok: false, reason: 'timeout' })
  })

  it('reports non-2xx statuses and network errors', async () => {
    const fetcher = fakeFetch({
      'https://missing.example/': { status: 404, body: 'nope' },
      'https://down.example/': { error: 'connection refused' },
    })
    expect(await fetchText('https://missing.example/', options(fetcher))).toMatchObject({
      ok: false,
      reason: 'status',
      status: 404,
      finalUrl: 'https://missing.example/',
    })
    expect(await fetchText('https://down.example/', options(fetcher))).toMatchObject({
      ok: false,
      reason: 'network',
      message: 'connection refused',
    })
  })

  it('sends one of the Rust user agents and Accept only when asked', async () => {
    const fetcher = fakeFetch({ 'https://site.example/': { body: 'ok' } })
    await fetchText('https://site.example/', options(fetcher))
    await fetchText(
      'https://site.example/',
      options(fetcher, { accept: 'text/html,application/xhtml+xml' }),
    )
    expect(USER_AGENTS).toHaveLength(5)
    expect(USER_AGENTS).toContain(fetcher.calls[0].headers['user-agent'])
    expect(fetcher.calls[0].headers.accept).toBeUndefined()
    expect(fetcher.calls[1].headers.accept).toBe('text/html,application/xhtml+xml')
  })

  it('decodes with the declared charset', async () => {
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9])
    const fetcher = fakeFetch({
      'https://latin.example/': {
        body: latin1,
        headers: { 'Content-Type': 'text/html; charset=iso-8859-1' },
      },
    })
    const result = await fetchText('https://latin.example/', options(fetcher))
    expect(result.ok && result.text).toBe('café')
  })
})
