import { describe, expect, it } from 'vitest'

import { linkBareIssueCodes, linkIssueCodes } from '@/utils/jiraMarkup'

const PREFIXES = ['IST', 'FON']
const link = (code: string) => `<a class="mention-issue" href="/issue/${code}" data-issue-code="${code}">${code}</a>`

describe('linkBareIssueCodes', () => {
  it('links a code and a sub-issue code of a known project', () => {
    expect(linkBareIssueCodes('<p>See IST-23 and IST-23-1.</p>', PREFIXES))
      .toBe(`<p>See ${link('IST-23')} and ${link('IST-23-1')}.</p>`)
  })

  it('leaves prefixes that are not projects as text', () => {
    const html = '<p>UTF-8, SHA-256, RLY-3-7</p>'
    expect(linkBareIssueCodes(html, PREFIXES)).toBe(html)
  })

  it('does not touch code blocks, inline code or existing links', () => {
    const html = '<pre><code>IST-23\n</code></pre><p><code>FON-1</code> <a href="/x">IST-5</a></p>'
    expect(linkBareIssueCodes(html, PREFIXES)).toBe(html)
  })

  it('links again after a skipped region closes', () => {
    expect(linkBareIssueCodes('<p><code>IST-1</code> IST-2</p>', PREFIXES))
      .toBe(`<p><code>IST-1</code> ${link('IST-2')}</p>`)
  })

  it('does not touch tag attributes', () => {
    const html = '<img alt="IST-23" src="/a/IST-23.png">'
    expect(linkBareIssueCodes(html, PREFIXES)).toBe(html)
  })

  it('ignores codes embedded in a longer word', () => {
    const html = '<p>XIST-23 IST-23a IST-23-1-2 feature/IST-23-slug</p>'
    expect(linkBareIssueCodes(html, PREFIXES)).toBe(html)
  })

  it('returns the input when there are no projects', () => {
    expect(linkBareIssueCodes('<p>IST-23</p>', [])).toBe('<p>IST-23</p>')
  })

  it('leaves the [[…]] form to linkIssueCodes', () => {
    expect(linkIssueCodes('<p>[[IST-23]]</p>')).toBe('<p><a class="mention-issue" href="/issue/IST-23">IST-23</a></p>')
  })
})
