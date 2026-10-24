import { encodeBase64 } from '../lib/base64'
import { escapeHtml } from '../lib/html'
import { loginCsp, NO_STORE } from '../security/headers'

export type LoginPageError = 'invalid_credentials' | 'rate_limited' | 'blocked'

export type LoginPageOptions = {
  next: string
  error: LoginPageError | null
  email: string
  nonce: string
  retryAfterMinutes: number | null
}

const FAVICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#0a0a0a"/>' +
  '<path d="M7 10v12h6m12-10a5 5 0 1 0 0 8v-4h-4" fill="none" stroke="#f97316" stroke-width="2.2" ' +
  'stroke-linecap="round" stroke-linejoin="round"/></svg>'

const STYLES = `:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --border: oklch(0.922 0 0);
  --input: oklch(0.922 0 0);
  --primary: oklch(0.646 0.222 41.116);
  --primary-foreground: oklch(0.985 0 0);
  --muted-foreground: oklch(0.556 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --radius: 0.625rem;
}
.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --primary: oklch(0.705 0.213 47.604);
  --primary-foreground: oklch(0.205 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --destructive: oklch(0.704 0.191 22.216);
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  display: flex; align-items: center; justify-content: center; padding: 16px;
  background: var(--background); color: var(--foreground);
  font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; font-size: 14px;
}
main {
  width: 100%; max-width: 380px; padding: 28px; border: 1px solid var(--border);
  border-radius: calc(var(--radius) * 1.4); background: var(--card);
}
h1 { margin: 0; font-size: 20px; font-weight: 600; }
p.subtitle { margin: 6px 0 22px; color: var(--muted-foreground); }
label { display: block; margin: 14px 0 6px; font-weight: 500; }
input {
  width: 100%; height: 38px; padding: 0 12px; border: 1px solid var(--input);
  border-radius: var(--radius); background: transparent; color: inherit; font: inherit;
}
input:focus { outline: 2px solid var(--primary); outline-offset: 1px; }
button {
  width: 100%; height: 38px; margin-top: 22px; border: 0; border-radius: var(--radius);
  background: var(--primary); color: var(--primary-foreground); font: inherit; font-weight: 600;
  cursor: pointer;
}
.alert {
  margin: 0 0 8px; padding: 10px 12px; border: 1px solid var(--destructive);
  border-radius: var(--radius); color: var(--destructive);
}`

const THEME_SCRIPT = `(function () {
  var theme = 'dark'
  try { theme = localStorage.getItem('theme') || 'dark' } catch (e) {}
  if (theme !== 'dark' && theme !== 'light' && theme !== 'system') theme = 'dark'
  if (theme === 'system') theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  document.documentElement.classList.add(theme)
})()`

function errorText(options: LoginPageOptions): string | null {
  switch (options.error) {
    case 'invalid_credentials':
      return 'Email or password is incorrect.'
    case 'rate_limited': {
      const minutes = Math.max(1, options.retryAfterMinutes ?? 15)
      return `Too many sign-in attempts. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`
    }
    case 'blocked':
      return 'This sign-in request was blocked. Reload the page and try again.'
    default:
      return null
  }
}

export function renderLoginPage(options: LoginPageOptions): string {
  const nonce = escapeHtml(options.nonce)
  const message = errorText(options)
  const alert =
    message === null ? '' : `<div class="alert" role="alert">${escapeHtml(message)}</div>`
  const favicon = `data:image/svg+xml,${encodeURIComponent(FAVICON)}`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Sign in · Leads Gen</title>
<link rel="icon" type="image/svg+xml" href="${escapeHtml(favicon)}">
<script nonce="${nonce}">${THEME_SCRIPT}</script>
<style nonce="${nonce}">${STYLES}</style>
</head>
<body>
<main>
<h1>Leads Gen</h1>
<p class="subtitle">Sign in to sales.weaveward.com</p>
${alert}
<form method="post" action="/login">
<input type="hidden" name="next" value="${escapeHtml(options.next)}">
<label for="email">Email</label>
<input id="email" name="email" type="email" autocomplete="username" maxlength="254" required autofocus value="${escapeHtml(options.email)}">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" maxlength="1024" required>
<button type="submit">Sign in</button>
</form>
</main>
</body>
</html>
`
}

export function newNonce(): string {
  return encodeBase64(crypto.getRandomValues(new Uint8Array(16)))
}

export function loginPageResponse(
  status: 200 | 401 | 403 | 429,
  options: Omit<LoginPageOptions, 'nonce'>,
  extraHeaders: Record<string, string> = {},
): Response {
  const nonce = newNonce()
  return new Response(renderLoginPage({ ...options, nonce }), {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': loginCsp(nonce),
      'Cache-Control': NO_STORE,
      ...extraHeaders,
    },
  })
}
