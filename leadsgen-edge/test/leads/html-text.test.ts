import { describe, expect, it } from 'vitest'
import { decodeHtmlEntities, scanMarkup } from '../../src/leads/html-text'

describe('decodeHtmlEntities', () => {
  it('decodes in one pass, so &amp;quot; becomes &quot; and never a quote', () => {
    expect(decodeHtmlEntities('&amp;quot;')).toBe('&quot;')
    expect(decodeHtmlEntities('&quot;&amp;&lt;&gt;&apos;&nbsp;')).toBe('"&<>\'\u00a0')
    expect(decodeHtmlEntities('&amp;amp;amp;')).toBe('&amp;amp;')
  })

  it('decodes &#64; and &#x40; (any case of x and of hex digits)', () => {
    expect(decodeHtmlEntities('jane&#64;acme.ai')).toBe('jane@acme.ai')
    expect(decodeHtmlEntities('jane&#x40;acme.ai')).toBe('jane@acme.ai')
    expect(decodeHtmlEntities('jane&#X40;acme.ai')).toBe('jane@acme.ai')
    expect(decodeHtmlEntities('&#x1F600;')).toBe('\u{1F600}')
  })

  it('maps invalid and C1 code points the way HTML does', () => {
    expect(decodeHtmlEntities('&#0;')).toBe('\ufffd')
    expect(decodeHtmlEntities('&#xD800;')).toBe('\ufffd')
    expect(decodeHtmlEntities('&#1114112;')).toBe('\ufffd')
    expect(decodeHtmlEntities('&#x80;&#150;&#x81;')).toBe('\u20ac\u2013\u0081')
  })

  it('keeps named references case-sensitive, except the legacy uppercase ones', () => {
    expect(decodeHtmlEntities('&QUOT;&AMP;&LT;&GT;')).toBe('"&<>')
    expect(decodeHtmlEntities('&Nbsp;&APOS;&Quot;')).toBe('&Nbsp;&APOS;&Quot;')
    expect(decodeHtmlEntities('&copy; &amp &#x;')).toBe('&copy; &amp &#x;')
  })
})

describe('scanMarkup', () => {
  it('keeps only the exact mailto: and MAILTO: prefixes, after decoding', () => {
    const html =
      '<a href="mailto:a@x.io">1</a><a href="MAILTO:b@x.io">2</a><a href="Mailto:c@x.io">3</a>' +
      '<a href="&#109;ailto:d@x.io">4</a><a href=" mailto:e@x.io">5</a>'
    expect(scanMarkup(html).mailtoHrefs).toEqual([
      'mailto:a@x.io',
      'MAILTO:b@x.io',
      'mailto:d@x.io',
    ])
  })

  it('reads the first href of real <a> start tags only', () => {
    const html =
      '<abbr href="mailto:no@x.io"></abbr><a\nclass="x"\nhref=\'mailto:yes@x.io\' href="mailto:dup@x.io">' +
      '</a href="mailto:end@x.io"><area href="mailto:area@x.io"><a title="a > b" href=mailto:gt@x.io>'
    expect(scanMarkup(html).mailtoHrefs).toEqual(['mailto:yes@x.io', 'mailto:gt@x.io'])
  })

  it('collects data-cfemail from any element, with or without quotes', () => {
    const html = '<span data-cfemail="0a0b"></span><i DATA-CFEMAIL=0c0d></i><b data-cfemail=\'0e\'>'
    expect(scanMarkup(html).cfemails).toEqual(['0a0b', '0c0d', '0e'])
  })

  it('skips comments and raw-text elements', () => {
    const html =
      '<!-- <a href="mailto:c@x.io"> --><style>a[href="x"]{}<a href="mailto:s@x.io"></style>' +
      '<SCRIPT>"<a href=\'mailto:j@x.io\'>"</script ><a href="mailto:ok@x.io">'
    expect(scanMarkup(html).mailtoHrefs).toEqual(['mailto:ok@x.io'])
  })

  it('stays fast on adversarial markup that would make a lazy regex quadratic', () => {
    const inputs = [
      '<a'.repeat(200_000),
      `<a ${'x'.repeat(400_000)}`,
      `<a href="${'mailto:'.repeat(60_000)}`,
      '<!--'.repeat(100_000),
    ]
    for (const html of inputs) {
      const started = performance.now()
      scanMarkup(html)
      expect(performance.now() - started).toBeLessThan(100)
    }
  })
})
