const REDACTIONS: readonly [RegExp, string][] = [
  [/pbkdf2_sha256\$[^\s'"]+/g, 'pbkdf2_sha256$<redacted>'],
  [/whsec_[A-Za-z0-9+/=]+/g, 'whsec_<redacted>'],
  [/\bre_[A-Za-z0-9_]{8,}/g, 're_<redacted>'],
  [/__Host-lg_session=[^;\s]+/g, '__Host-lg_session=<redacted>'],
  [/X'[0-9a-fA-F]{16,}'/g, "X'<redacted>'"],
  [/[A-Za-z0-9+/]{200,}={0,2}/g, '<base64 redacted>'],
]

// Last line of defence for anything echoed from Wrangler or an error: hashes, keys, session cookies
// and encoded content never reach the terminal.
export function redact(text: string): string {
  return REDACTIONS.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text,
  )
}
