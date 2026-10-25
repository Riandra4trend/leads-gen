import { describe, expect, it } from 'vitest'
import { redact } from '../../scripts/lib/redact.mts'

// Assembled at runtime so no credential-shaped literal is committed (the CI secret scan).
const FAKE_HASH = ['pbkdf2_sha256', '100000', 'S'.repeat(22), 'D'.repeat(43)].join('$')
const FAKE_API_KEY = ['re', 'K'.repeat(30)].join('_')
const FAKE_WEBHOOK_SECRET = ['whsec', 'W'.repeat(32)].join('_')
const FAKE_TOKEN = 't'.repeat(43)

describe('redact (scripts output)', () => {
  it('hides password hashes, Resend keys, webhook secrets and session cookies', () => {
    const shown = redact(
      [
        `VALUES ('usr_1', 'a@weaveward.com', '${FAKE_HASH}')`,
        `RESEND_API_KEY=${FAKE_API_KEY}`,
        `RESEND_WEBHOOK_SECRET="${FAKE_WEBHOOK_SECRET} ${FAKE_WEBHOOK_SECRET}"`,
        `Set-Cookie: __Host-lg_session=${FAKE_TOKEN}; Path=/`,
      ].join('\n'),
    )
    for (const secret of [FAKE_HASH, FAKE_API_KEY, FAKE_WEBHOOK_SECRET, FAKE_TOKEN]) {
      expect(shown).not.toContain(secret)
    }
    expect(shown).toContain("'pbkdf2_sha256$<redacted>')")
    expect(shown).toContain('RESEND_API_KEY=re_<redacted>')
    expect(shown).toContain('"whsec_<redacted> whsec_<redacted>"')
    expect(shown).toContain('__Host-lg_session=<redacted>; Path=/')
  })

  it('hides hex-encoded SQL text and long base64 content', () => {
    const hex = '48656c6c6f20'.repeat(4)
    expect(redact(`summary = CAST(X'${hex}' AS TEXT)`)).toBe(
      "summary = CAST(X'<redacted>' AS TEXT)",
    )
    const base64 = 'JVBERi0xLjQK'.repeat(20)
    expect(redact(`value ${base64} end`)).toBe('value <base64 redacted> end')
  })

  it('leaves ordinary messages untouched', () => {
    const message =
      'wrangler d1 execute failed (exit 1):\nno such table: d1_migrations (re_run later)'
    expect(redact(message)).toBe(message)
  })
})
