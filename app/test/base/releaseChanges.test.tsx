import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { inline, changesFor, parseChanges, ReleaseChanges } from '../../src/base/releaseChanges'
import { SAMPLE_CHANGES } from '../../src/base/platform/fake'

describe('release changes', () => {
  it("picks the reader's section, English when theirs is missing, and all of it without sections", () => {
    const ko = changesFor(SAMPLE_CHANGES, 'ko')
    expect(ko.startsWith('- **기능 수정 가능하게 설치**')).toBe(true)
    expect(ko).not.toContain('###')
    expect(ko).not.toContain('Install so features')
    expect(changesFor(SAMPLE_CHANGES, 'de')).toBe(changesFor(SAMPLE_CHANGES, 'en'))
    expect(changesFor('###\tKO \n- 하나\n### EN\n- one', 'ko')).toBe('- 하나')
    expect(changesFor('  Just a line.  ', 'ko')).toBe('Just a line.')
  })
  it('reads headings, paragraphs and one level of list nesting', () => {
    expect(
      parseChanges('## Title ##\n\nA paragraph\nthat runs on.\n\n- one\n  continued\n- two\n  - two.a\n    more\n\n* three\nAfter.'),
    ).toEqual([
      { kind: 'heading', text: 'Title' },
      { kind: 'paragraph', text: 'A paragraph that runs on.' },
      {
        kind: 'list',
        items: [
          { text: 'one continued', items: [] },
          { text: 'two', items: ['two.a more'] },
          { text: 'three After.', items: [] },
        ],
      },
    ])
    // A blank line keeps a list one list; a plain line after it is a paragraph of its own.
    expect(parseChanges('- a\n\n- b\n\nAfter.')).toEqual([
      { kind: 'list', items: [{ text: 'a', items: [] }, { text: 'b', items: [] }] },
      { kind: 'paragraph', text: 'After.' },
    ])
    expect(parseChanges('  \n\n')).toEqual([])
  })
  it('draws bold and code as elements and leaves an unmatched marker as typed', () => {
    const { container } = render(<p>{inline('a **b** `c` d ** e')}</p>)
    expect(container.querySelector('strong')?.textContent).toBe('b')
    expect(container.querySelector('code')?.textContent).toBe('c')
    expect(container.textContent).toBe('a b c d ** e')
  })
  it("renders the reader's section as a real list, with no markup of the changes' own", () => {
    const { container } = render(<ReleaseChanges text={SAMPLE_CHANGES} lang="ko" />)
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(3)
    expect(items[0]!.querySelector('strong')?.textContent).toBe('기능 수정 가능하게 설치')
    expect(container.textContent).not.toMatch(/###|\*\*|^- /)
    expect(container.textContent).not.toContain('Install so features')
  })
  it('shows HTML in the changes as text, never as elements', () => {
    const { container } = render(<ReleaseChanges text={'### en\n- <img src=x onerror=alert(1)> **<script>bad()</script>**'} lang="en" />)
    expect(container.querySelector('img, script')).toBeNull()
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(container.querySelector('strong')?.textContent).toBe('<script>bad()</script>')
  })
  it('draws nothing for empty changes', () => {
    const { container } = render(<ReleaseChanges text={'### ko\n\n### en\n'} lang="ko" />)
    expect(container.innerHTML).toBe('')
  })
})
