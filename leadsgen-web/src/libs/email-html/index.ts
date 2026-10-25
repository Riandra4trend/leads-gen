import DOMPurify, { type Config, type UponSanitizeElementHookEvent } from 'dompurify'

export type TInlineImages = Record<string, string>

export type TSanitizeOptions = {
  remoteImages: boolean
  inlineImages?: TInlineImages
}

export type TSanitizedEmail = {
  html: string
  blockedImages: number
}

const SANITIZE_CONFIG = {
  WHOLE_DOCUMENT: false,
  FORCE_BODY: true,
  FORBID_TAGS: [
    'script',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'applet',
    'meta',
    'link',
    'base',
    'svg',
    'math',
    'video',
    'audio',
    'source',
    'track',
  ],
  FORBID_ATTR: ['srcset', 'ping', 'formaction', 'background', 'poster'],
  ALLOW_DATA_ATTR: false,
} satisfies Config

const LINK_URL = /^(?:https?|mailto):/i
const REMOTE_URL = /^(?:https?:)?\/\//i
const DATA_URL = /^data:/i
const CID_URL = /^cid:/i
const CSS_URL = /url\(\s*(['"]?)(.*?)\1\s*\)/gi
const LINK_ELEMENTS = new Set(['A', 'AREA'])

const purifier = DOMPurify(window)

function decodeContentId(raw: string): string {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

export function normalizeContentId(value: string): string {
  return decodeContentId(value.trim().replace(CID_URL, ''))
    .trim()
    .replace(/^<(.*)>$/s, '$1')
}

export function sanitizeEmailHtml(html: string, options: TSanitizeOptions): TSanitizedEmail {
  const inlineImages = options.inlineImages ?? {}
  let blockedImages = 0

  const neutralizeCss = (css: string) =>
    css.replace(CSS_URL, (match, _quote: string, url: string) => {
      const target = url.trim()
      const remote = REMOTE_URL.test(target)
      if (DATA_URL.test(target) || (remote && options.remoteImages)) {
        return match
      }
      if (remote) {
        blockedImages += 1
      }
      return 'none'
    })

  const sanitizeLink = (element: Element) => {
    const href = (element.getAttribute('href') ?? '').trim()
    if (LINK_ELEMENTS.has(element.nodeName) && LINK_URL.test(href)) {
      element.setAttribute('target', '_blank')
      element.setAttribute('rel', 'noopener noreferrer nofollow')
      return
    }
    element.removeAttribute('href')
  }

  const sanitizeSource = (element: Element) => {
    const src = (element.getAttribute('src') ?? '').trim()
    if (element.nodeName !== 'IMG') {
      element.removeAttribute('src')
    } else if (CID_URL.test(src)) {
      const image = inlineImages[normalizeContentId(src)]
      if (image) {
        element.setAttribute('src', image)
      } else {
        element.removeAttribute('src')
      }
    } else if (REMOTE_URL.test(src)) {
      if (!options.remoteImages) {
        element.setAttribute('data-remote-src', src)
        element.removeAttribute('src')
        blockedImages += 1
      }
    } else if (!DATA_URL.test(src)) {
      element.removeAttribute('src')
    }
  }

  const beforeElement = (node: Node, event: UponSanitizeElementHookEvent) => {
    if (event.tagName === 'style' && node.textContent) {
      node.textContent = neutralizeCss(node.textContent)
    }
  }

  const afterAttributes = (node: Node) => {
    if (!(node instanceof Element)) {
      return
    }
    if (node.hasAttribute('href')) {
      sanitizeLink(node)
    }
    if (node.hasAttribute('src')) {
      sanitizeSource(node)
    }
    const style = node.getAttribute('style')
    if (style !== null) {
      node.setAttribute('style', neutralizeCss(style))
    }
  }

  purifier.addHook('uponSanitizeElement', beforeElement)
  purifier.addHook('afterSanitizeAttributes', afterAttributes)
  try {
    return { html: purifier.sanitize(html, SANITIZE_CONFIG), blockedImages }
  } finally {
    purifier.removeHook('uponSanitizeElement', beforeElement)
    purifier.removeHook('afterSanitizeAttributes', afterAttributes)
  }
}

export function emailFrameCsp(remoteImages: boolean): string {
  const images = remoteImages ? 'data: blob: https:' : 'data: blob:'
  return `default-src 'none'; img-src ${images}; style-src 'unsafe-inline'; font-src data:; media-src 'none'; form-action 'none'`
}

export function documentFor(clean: string, options: { remoteImages: boolean }): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${emailFrameCsp(options.remoteImages)}">`,
    '<meta name="referrer" content="no-referrer"><base target="_blank">',
    '<style>img{max-width:100%;height:auto}</style></head>',
    `<body>${clean}</body></html>`,
  ].join('')
}
