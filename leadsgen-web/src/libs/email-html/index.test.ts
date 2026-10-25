import { describe, expect, it } from 'vitest'
import { documentFor, emailFrameCsp, normalizeContentId, sanitizeEmailHtml } from './index'

const BLOCKED = { remoteImages: false }
const ALLOWED = { remoteImages: true }

const XSS_POLYGLOTS = [
  'jaVasCript:/*-/*`/*\\`/*\'/*"/**/(/* */oNcliCk=alert() )//%0D%0A%0d%0a//</stYle/</titLe/</teXtarEa/</scRipt/--!>\\x3csVg/<sVg/oNloAd=alert()//>\\x3e',
  '<img src=x onerror=alert(1)>',
  '<svg><script>alert(1)</script></svg>',
  '<svg/onload=alert(1)>',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="  JaVaScRiPt:alert(1)">x</a>',
  '<a href="java&#x09;script:alert(1)">x</a>',
  '<a href="&#106;avascript:alert(1)">x</a>',
  '<a href="vbscript:msgbox(1)">x</a>',
  '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
  '<iframe src="https://evil.example"></iframe>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>',
  '<form action="https://evil.example"><input name="password"><button>Go</button></form>',
  '<body onload=alert(1)><p>hi</p></body>',
  '<div style="background:url(javascript:alert(1))">x</div>',
  '<object data="javascript:alert(1)"></object>',
  '<embed src="javascript:alert(1)">',
  '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
  '<base href="javascript:alert(1)//">',
  '<details open ontoggle=alert(1)>x</details>',
  '<video><source onerror=alert(1)></video>',
  '<audio src=x onerror=alert(1)>',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<isindex type=image src=1 onerror=alert(1)>',
  '<marquee onstart=alert(1)>x</marquee>',
  '<template><script>alert(1)</script></template>',
  '"><script>alert(1)</script>',
  '<scr<script>ipt>alert(1)</scr</script>ipt>',
  '<a href="#" onclick="alert(1)">click</a>',
  '<table background="javascript:alert(1)"><tr><td>x</td></tr></table>',
  '<img src="https://ok.example/a.png" srcset="javascript:alert(1) 2x">',
  '<a href="https://ok.example" ping="https://tracker.example">x</a>',
  '<button formaction="javascript:alert(1)">x</button>',
  '<style>@import "javascript:alert(1)";</style><p>x</p>',
  '<p>safe</p><!--<script>alert(1)</script>-->',
]

function parse(html: string): Document {
  return new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html')
}

function attributesOf(document: Document): Attr[] {
  return Array.from(document.body.querySelectorAll('*')).flatMap((element) =>
    Array.from(element.attributes),
  )
}

describe('sanitizeEmailHtml', () => {
  it.each(XSS_POLYGLOTS)('neutralizes %s', (payload) => {
    for (const options of [BLOCKED, ALLOWED]) {
      const { html } = sanitizeEmailHtml(payload, options)
      const document = parse(html)
      expect(html.toLowerCase()).not.toContain('<script')
      expect(html.toLowerCase()).not.toContain('<iframe')
      expect(
        document.querySelector('script, iframe, form, input, button, object, embed'),
      ).toBeNull()
      expect(document.querySelector('meta, link, base, svg, math, video, audio')).toBeNull()
      for (const attribute of attributesOf(document)) {
        const value = attribute.value.replace(/\s/g, '').toLowerCase()
        expect(attribute.name.toLowerCase().startsWith('on')).toBe(false)
        expect(value).not.toContain('javascript:')
        expect(value).not.toContain('vbscript:')
      }
      for (const link of document.querySelectorAll('[href]')) {
        expect(link.getAttribute('href')).toMatch(/^(?:https?|mailto):/i)
      }
    }
  })

  it('removes javascript:, data: and vbscript: links but keeps their text', () => {
    const hrefs = [
      'javascript:alert(1)',
      ' JaVaScRiPt:alert(1)',
      'java&#x09;script:alert(1)',
      'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
      'DATA:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'VBScript:msgbox(1)',
    ]
    for (const options of [BLOCKED, ALLOWED]) {
      for (const href of hrefs) {
        const document = parse(sanitizeEmailHtml(`<a href="${href}">read more</a>`, options).html)
        const link = document.querySelector('a')
        expect(link?.textContent).toBe('read more')
        expect(link?.hasAttribute('href')).toBe(false)
      }
    }
  })

  it('removes meta refresh, forms and frames entirely', () => {
    const { html } = sanitizeEmailHtml(
      '<meta http-equiv="refresh" content="0;url=https://evil.example"><form action="https://evil.example"><input name="q"></form><iframe src="https://evil.example"></iframe><frameset><frame src="https://evil.example"></frameset><p>kept</p>',
      ALLOWED,
    )
    expect(html).toBe('<p>kept</p>')
  })

  it('removes event handlers but keeps the content', () => {
    const { html } = sanitizeEmailHtml('<p onclick="alert(1)" class="x">Hello</p>', BLOCKED)
    expect(html).toBe('<p class="x">Hello</p>')
  })

  it('keeps safe links and opens them outside the frame', () => {
    const document = parse(
      sanitizeEmailHtml(
        '<a href="https://acme.example/pricing">pricing</a><a href="mailto:jane@acme.example">mail</a>',
        BLOCKED,
      ).html,
    )
    const links = Array.from(document.querySelectorAll('a'))
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      'https://acme.example/pricing',
      'mailto:jane@acme.example',
    ])
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow')
    }
  })

  it('drops links with any other scheme or a relative target', () => {
    for (const href of ['ftp://files.example/x', '/relative/path', 'tel:+6200000', 'blob:x']) {
      const document = parse(sanitizeEmailHtml(`<a href="${href}">x</a>`, BLOCKED).html)
      expect(document.querySelector('a')?.hasAttribute('href')).toBe(false)
    }
  })

  it('moves remote images aside and counts them while blocked', () => {
    const payload =
      '<img src="https://tracker.example/open.gif" alt="t"><img src="//cdn.example/logo.png">'
    const result = sanitizeEmailHtml(payload, BLOCKED)
    const images = Array.from(parse(result.html).querySelectorAll('img'))
    expect(result.blockedImages).toBe(2)
    expect(images.map((image) => image.hasAttribute('src'))).toEqual([false, false])
    expect(images.map((image) => image.getAttribute('data-remote-src'))).toEqual([
      'https://tracker.example/open.gif',
      '//cdn.example/logo.png',
    ])
  })

  it('keeps remote images when the reader allows them', () => {
    const result = sanitizeEmailHtml('<img src="https://cdn.example/logo.png">', ALLOWED)
    expect(result.blockedImages).toBe(0)
    expect(parse(result.html).querySelector('img')?.getAttribute('src')).toBe(
      'https://cdn.example/logo.png',
    )
  })

  it('keeps inline data images and drops other image sources', () => {
    const dataImage = 'data:image/png;base64,iVBORw0KGgo='
    const kept = parse(sanitizeEmailHtml(`<img src="${dataImage}">`, BLOCKED).html)
    expect(kept.querySelector('img')?.getAttribute('src')).toBe(dataImage)
    const dropped = parse(sanitizeEmailHtml('<img src="images/logo.png">', BLOCKED).html)
    expect(dropped.querySelector('img')?.hasAttribute('src')).toBe(false)
  })

  it('rewrites cid images from the inline map and drops unknown ones', () => {
    const inlineImages = { 'logo@acme': 'data:image/png;base64,AAAA' }
    const result = sanitizeEmailHtml('<img src="cid:logo@acme"><img src="cid:missing@acme">', {
      remoteImages: false,
      inlineImages,
    })
    const images = Array.from(parse(result.html).querySelectorAll('img'))
    expect(images[0].getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(images[1].hasAttribute('src')).toBe(false)
    expect(result.blockedImages).toBe(0)
  })

  it('neutralizes remote CSS urls in inline styles while blocked', () => {
    const payload =
      '<td style="background: #fff url(\'https://tracker.example/bg.png\') no-repeat; color: red">x</td>'
    const blocked = sanitizeEmailHtml(`<table><tr>${payload}</tr></table>`, BLOCKED)
    const style = parse(blocked.html).querySelector('td')?.getAttribute('style') ?? ''
    expect(style).not.toContain('tracker.example')
    expect(style).toContain('none')
    expect(style).toContain('color: red')
    expect(blocked.blockedImages).toBe(1)
    const allowed = sanitizeEmailHtml(`<table><tr>${payload}</tr></table>`, ALLOWED)
    expect(allowed.html).toContain('https://tracker.example/bg.png')
  })

  it('drops non-remote CSS urls even when images are allowed', () => {
    const { html } = sanitizeEmailHtml(
      '<p style="background:url(javascript:alert(1)); list-style-image: url(images/dot.png)">x</p>',
      ALLOWED,
    )
    const style = parse(html).querySelector('p')?.getAttribute('style') ?? ''
    expect(style).not.toContain('javascript')
    expect(style).not.toContain('images/dot.png')
  })

  it('keeps style blocks, including those in the head, and neutralizes their remote urls', () => {
    const payload =
      '<html><head><style>.hero{background:url(https://tracker.example/h.png)} p{color:#333}</style></head><body><p class="hero">Hi</p></body></html>'
    const blocked = sanitizeEmailHtml(payload, BLOCKED)
    expect(blocked.html).toContain('<style>')
    expect(blocked.html).toContain('p{color:#333}')
    expect(blocked.html).not.toContain('tracker.example')
    expect(blocked.html).toContain('<p class="hero">Hi</p>')
    expect(sanitizeEmailHtml(payload, ALLOWED).html).toContain('https://tracker.example/h.png')
  })

  it('removes data attributes, srcset, ping and background attributes', () => {
    const { html } = sanitizeEmailHtml(
      '<div data-track="1" background="https://x.example/b.png"><a href="https://ok.example" ping="https://t.example">x</a><img src="data:image/gif;base64,R0lGOD" srcset="https://x.example/2x.png 2x"></div>',
      BLOCKED,
    )
    expect(html).not.toContain('data-track')
    expect(html).not.toContain('background=')
    expect(html).not.toContain('ping=')
    expect(html).not.toContain('srcset')
  })

  it('applies the options of each call independently', () => {
    const payload = '<img src="https://cdn.example/a.png">'
    expect(sanitizeEmailHtml(payload, BLOCKED).blockedImages).toBe(1)
    expect(sanitizeEmailHtml(payload, ALLOWED).html).toContain('src="https://cdn.example/a.png"')
    expect(sanitizeEmailHtml(payload, BLOCKED).html).not.toContain(' src=')
  })
})

describe('normalizeContentId', () => {
  it('strips the scheme, brackets and URL encoding', () => {
    expect(normalizeContentId('cid:logo@acme')).toBe('logo@acme')
    expect(normalizeContentId('<logo@acme>')).toBe('logo@acme')
    expect(normalizeContentId('cid:logo%40acme')).toBe('logo@acme')
    expect(normalizeContentId('cid:%E0%A4%A')).toBe('%E0%A4%A')
  })
})

describe('the frame document', () => {
  it('blocks remote content unless images are allowed', () => {
    expect(emailFrameCsp(false)).toBe(
      "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src data:; media-src 'none'; form-action 'none'",
    )
    expect(emailFrameCsp(true)).toBe(
      "default-src 'none'; img-src data: blob: https:; style-src 'unsafe-inline'; font-src data:; media-src 'none'; form-action 'none'",
    )
  })

  it('wraps the clean HTML with the CSP, referrer policy and link target', () => {
    const document = new DOMParser().parseFromString(
      documentFor('<p>Hello</p>', { remoteImages: false }),
      'text/html',
    )
    expect(
      document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'),
    ).toBe(emailFrameCsp(false))
    expect(document.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe(
      'no-referrer',
    )
    expect(document.querySelector('base')?.getAttribute('target')).toBe('_blank')
    expect(document.body.innerHTML).toBe('<p>Hello</p>')
    expect(documentFor('', { remoteImages: true })).toContain('img-src data: blob: https:')
  })
})
