import { describe, expect, it } from 'vitest'
import {
  formattedSender,
  profileFromDocument,
  profileFromToml,
  senderProblem,
  type ProfileMappingResult,
} from '../../scripts/lib/profile-mapping'
import exampleToml from '../fixtures/scripts/leadsgen.example.toml?raw'

const SENTINEL = 'sentinel-api-token-value'

function expectOk(result: ProfileMappingResult) {
  if (!result.ok) throw new Error(`expected a mapped profile, got: ${result.errors.join('; ')}`)
  return result.value
}

function minimalToml(extra = ''): string {
  return [
    '[email]',
    'from = "sales@weaveward.com"',
    `api_token = "${SENTINEL}"`,
    '[applicant]',
    'name = "Ada Lovelace"',
    'email = "ada@example.dev"',
    'resume_path = "resume.pdf"',
    '[template]',
    'subject = "Hello {{company_name}}"',
    'body = "Hi {{founder_first_name}}"',
    extra,
  ].join('\n')
}

describe('profileFromToml with leadsgen.example.toml (Rust example_config_parses)', () => {
  const value = expectOk(profileFromToml(exampleToml))

  it('keeps the daily limit and the template variables', () => {
    expect(value.profile.outreach.daily_limit).toBe(20)
    expect(value.profile.template.body).toContain('{{founder_first_name}}')
    expect(value.profile.outreach).toEqual({
      daily_limit: 20,
      min_delay_secs: 2,
      max_delay_secs: 5,
    })
  })

  it('formats the sender like the Rust formatted_sender (example_config_defaults_to_cloudflare)', () => {
    expect(formattedSender(value.profile.sender)).toBe('Your Name <hello@yourdomain.com>')
  })

  it('maps the applicant, highlights and resume path', () => {
    expect(value.profile.applicant).toMatchObject({
      name: 'Your Name',
      email: 'you@yourdomain.com',
      portfolio: 'https://yourdomain.com',
      max_highlights: 3,
    })
    expect(value.profile.applicant.highlights).toHaveLength(4)
    expect(value.profile.applicant.highlights[0]).toMatchObject({
      keywords: ['infrastructure', 'developer tools', 'data', 'api'],
      pinned: false,
    })
    expect(value.resumePath).toBe('resume.pdf')
    expect(value.warnings).toEqual([])
  })
})

describe('profileFromToml', () => {
  it('never reads [email].api_token, provider or cloudflare_account_id', () => {
    const forbidden = new Set(['api_token', 'provider', 'cloudflare_account_id'])
    const email = new Proxy(
      { from: 'sales@weaveward.com', from_name: 'Sales', api_token: SENTINEL, provider: 'resend' },
      {
        get(target, key, receiver) {
          if (typeof key === 'string' && forbidden.has(key)) throw new Error(`read ${key}`)
          return Reflect.get(target, key, receiver)
        },
        ownKeys() {
          throw new Error('enumerated [email]')
        },
      },
    )
    const result = profileFromDocument({
      email,
      applicant: { name: 'Ada', email: 'ada@example.dev' },
      template: { subject: 'S', body: 'B' },
    })
    expect(expectOk(result).profile.sender).toEqual({
      address: 'sales@weaveward.com',
      name: 'Sales',
    })
  })

  it('keeps the token out of every result', () => {
    expect(JSON.stringify(profileFromToml(minimalToml()))).not.toContain(SENTINEL)
    const broken = profileFromToml(minimalToml('[outreach]\ndaily_limit = "many"'))
    expect(broken.ok).toBe(false)
    expect(JSON.stringify(broken)).not.toContain(SENTINEL)
  })

  it('applies the Rust defaults when optional fields are missing', () => {
    const value = expectOk(profileFromToml(minimalToml()))
    expect(value.profile.applicant).toMatchObject({
      portfolio: null,
      max_highlights: 3,
      highlights: [],
    })
    expect(value.profile.outreach).toEqual({
      daily_limit: 20,
      min_delay_secs: 2,
      max_delay_secs: 5,
    })
    expect(value.profile.sender).toEqual({ address: 'sales@weaveward.com', name: null })
  })

  it('turns blank optional strings into null and lowercases the sender', () => {
    const toml = minimalToml('[outreach]\ndaily_limit = 5')
      .replace('from = "sales@weaveward.com"', 'from = " Sales@Weaveward.com "\nfrom_name = "  "')
      .replace('resume_path = "resume.pdf"', 'resume_path = ""\nportfolio = " "')
    const value = expectOk(profileFromToml(toml))
    expect(value.profile.sender).toEqual({ address: 'sales@weaveward.com', name: null })
    expect(value.profile.applicant.portfolio).toBeNull()
    expect(value.resumePath).toBeNull()
    expect(value.warnings).toEqual(['email.from was trimmed and lowercased'])
  })

  it('clamps daily_limit to 0..100 with a warning', () => {
    const high = expectOk(profileFromToml(minimalToml('[outreach]\ndaily_limit = 500')))
    expect(high.profile.outreach.daily_limit).toBe(100)
    expect(high.warnings).toEqual(['outreach.daily_limit was clamped to 100 (allowed 0..100)'])
    const low = expectOk(profileFromToml(minimalToml('[outreach]\ndaily_limit = -3')))
    expect(low.profile.outreach.daily_limit).toBe(0)
  })

  it('reports field paths without the values', () => {
    const toml = minimalToml('[outreach]\nmin_delay_secs = 9\nmax_delay_secs = 3')
      .replace('email = "ada@example.dev"', 'email = "secret-but-not-an-address"')
      .replace('name = "Ada Lovelace"', 'name = 42')
    const result = profileFromToml(toml)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors).toEqual(['applicant.name: expected a string'])
    const schemaErrors = profileFromToml(toml.replace('name = 42', 'name = "Ada"'))
    if (schemaErrors.ok) throw new Error('expected schema errors')
    expect(schemaErrors.errors.map((error) => error.split(':')[0]).sort()).toEqual([
      'applicant.email',
      'outreach.min_delay_secs',
    ])
    expect(JSON.stringify(schemaErrors)).not.toContain('secret-but-not-an-address')
  })

  it('reports a syntax error by position only, never with the source text', () => {
    const result = profileFromToml(
      `[email]\nfrom = "sales@weaveward.com"\napi_token = "${SENTINEL}`,
    )
    expect(result).toEqual({
      ok: false,
      errors: [expect.stringMatching(/^leadsgen\.toml is not valid TOML \(line 3, column \d+\)$/)],
    })
    expect(JSON.stringify(result)).not.toContain(SENTINEL)
  })

  it('requires the email, applicant and template tables', () => {
    const result = profileFromToml('[storage]\ndatabase_path = "x.db"\n')
    expect(result).toEqual({
      ok: false,
      errors: ['email: missing table', 'applicant: missing table', 'template: missing table'],
    })
  })
})

describe('senderProblem', () => {
  it('accepts a sending address at an allowed domain', () => {
    expect(senderProblem('riandradiva@weaveward.com', ['weaveward.com'])).toBeNull()
  })

  it('rejects other domains, reserved local parts and an empty allowlist', () => {
    expect(senderProblem('hello@yourdomain.com', ['weaveward.com'])).toMatch(/weaveward\.com/)
    expect(senderProblem('noreply@weaveward.com', ['weaveward.com'])).not.toBeNull()
    expect(senderProblem('sales@weaveward.com', [])).toMatch(/sending is disabled/)
  })
})
