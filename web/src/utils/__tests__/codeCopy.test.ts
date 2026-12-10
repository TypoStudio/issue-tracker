// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'

import { addCodeCopyButtons, codeBlockText } from '@/utils/codeCopy'

describe('addCodeCopyButtons', () => {
  it('wraps each code block with one button and leaves inline code alone', () => {
    const html = '<p>run <code>ls</code></p><pre><code class="language-sh">git status\n</code></pre><pre><code>a\n</code></pre>'
    const out = addCodeCopyButtons(html, '코드 복사')

    const root = document.createElement('div')
    root.innerHTML = out
    const buttons = root.querySelectorAll('button[data-code-copy]')
    expect(buttons).toHaveLength(2)
    expect(root.querySelector('p button')).toBeNull()
    expect(buttons[0]!.getAttribute('aria-label')).toBe('코드 복사')
    expect(codeBlockText(buttons[0]!)).toBe('git status')
    expect(codeBlockText(buttons[1]!)).toBe('a')
  })

  it('returns HTML without a code block unchanged', () => {
    const html = '<p>no code, <code>inline</code> only</p>'
    expect(addCodeCopyButtons(html, 'Copy')).toBe(html)
  })

  it('escapes the label into the attribute', () => {
    const out = addCodeCopyButtons('<pre>x</pre>', 'a"b')
    expect(out).toContain('title="a&quot;b"')
  })
})
