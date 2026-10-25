import { describe, expect, it } from 'vitest'
import { scanEmails, scanEmailsCounted } from '../../src/leads/email-scan'
import { seededRandom } from '../support/random'
import batchJson from '../fixtures/leads/batch.json?raw'
import companyPage from '../fixtures/leads/company_page.html?raw'
import websiteHtml from '../fixtures/leads/website.html?raw'

// The Rust pattern, run as a JavaScript regex; fine on small documents, quadratic on long runs.
const RUST_EMAIL_PATTERN =
  /[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}/g

function wholeDocumentScan(text: string): string[] {
  return [...text.matchAll(RUST_EMAIL_PATTERN)].map((match) => match[0])
}

const LOCAL = 'abcXYZ019._%+-'
const LABEL = 'abcxyzQ09-'
const NOISE = 'aZ9._%+-@:<>"/ =;,\n'

function pick(random: () => number, alphabet: string): string {
  return alphabet[Math.floor(random() * alphabet.length)]
}

function run(random: () => number, alphabet: string, min: number, max: number): string {
  const length = min + Math.floor(random() * (max - min + 1))
  let text = ''
  for (let i = 0; i < length; i += 1) text += pick(random, alphabet)
  return text
}

// Documents mix address-like segments with short noise; every local-part run stays under 64
// characters and every domain under 9 dotted labels, the documented limits of the scanner.
function generatedDocument(random: () => number): string {
  const segments: string[] = []
  const count = 1 + Math.floor(random() * 12)
  for (let i = 0; i < count; i += 1) {
    if (random() < 0.5) {
      const labels = Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
        run(random, LABEL, 0, 8),
      )
      const tld = run(random, 'abcdefghijklmnopqrstuvwxyzABC', 0, 30)
      segments.push(`${run(random, LOCAL, 0, 20)}@${labels.join('.')}.${tld}`)
    } else {
      segments.push(run(random, NOISE, 0, 16))
    }
  }
  return segments.join(random() < 0.5 ? ' ' : '<br>')
}

describe('linear-time email scanner', () => {
  it('finds the same matches as the Rust pattern on the fixtures', () => {
    for (const text of [websiteHtml, companyPage, batchJson]) {
      expect(scanEmails(text)).toEqual(wholeDocumentScan(text))
    }
    expect(scanEmails(websiteHtml)).toEqual([
      'logo@2x.png',
      'hero@3x.png',
      'Grace@ledgerly.ai',
      'support@ledgerly.ai',
      'noreply@ledgerly.ai',
      'investor@othercorp.com',
    ])
  })

  it('finds the same matches as the Rust pattern on 1000 generated documents', () => {
    const random = seededRandom(20261025)
    for (let i = 0; i < 1000; i += 1) {
      const text = generatedDocument(random)
      expect(scanEmails(text), text).toEqual(wholeDocumentScan(text))
    }
  })

  it('reproduces the greedy domain choices of the regex', () => {
    const cases = [
      'a@b.com',
      'a@b.co1',
      'a@b.c-d.com',
      'x@a.bc-de',
      'a@b.cd.efghijklmnopqrstuvwxyzabc',
      'a@b..com c@d.io',
      'a.b@c.d.e.f.g.h.i.j.k',
      '-.%a+b@x-y.org.',
      'a@@b.com @x.com x@.com',
      'mailto:a@x.com,b@y.com',
    ]
    for (const text of cases) expect(scanEmails(text), text).toEqual(wholeDocumentScan(text))
  })

  it('drops local parts longer than 64 characters (RFC 5321)', () => {
    expect(scanEmails(`${'a'.repeat(64)}@x.com`)).toEqual([`${'a'.repeat(64)}@x.com`])
    expect(scanEmails(`${'a'.repeat(65)}@x.com`)).toEqual([])
    expect(scanEmails(`${'a'.repeat(65)}@x.com b@y.org`)).toEqual(['b@y.org'])
  })

  it('stays linear on inputs that make a backtracking regex quadratic', () => {
    const inputs = [
      'a'.repeat(200_000),
      `${'QUJDRA+/'.repeat(150_000 / 8)}@x.com`,
      Array.from({ length: 10_000 }, (_, i) => `ab${i % 7}`).join('@'),
      '@'.repeat(100_000),
      `${'a.'.repeat(50_000)}@${'b-'.repeat(50_000)}`,
    ]
    for (const text of inputs) {
      const started = performance.now()
      const { steps } = scanEmailsCounted(text)
      const elapsed = performance.now() - started
      expect(steps).toBeLessThanOrEqual(4 * text.length)
      expect(elapsed).toBeLessThan(50)
    }
  })
})
