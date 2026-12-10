// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'

// DOMPurify needs a real browser DOM: under happy-dom it mis-parses. What matters here is that every
// piece of user HTML goes through the sanitiser; what the sanitiser itself does is its own concern.
const sanitize = vi.hoisted(() => vi.fn((html: string) => html.replace(/<script[\s\S]*?<\/script>/g, '').replace(/ onerror=[^\s>]+/g, '')))
vi.mock('@/utils/jiraMarkup', () => ({ sanitizeHtml: sanitize, renderMarkup: (s: string) => s, joinSplitTableRows: (s: string) => s }))

import { buildIssuePrintHtml, printIssue, type IssuePrintLabels } from '@/utils/issuePrint'

const labels: IssuePrintLabels = {
  status: (k) => `s:${k}`, type: (k) => `t:${k}`, priority: (k) => `p:${k}`,
  reporter: 'R', assignees: 'A', period: 'D', tags: 'G', description: 'BODY', subIssues: 'SUBS', comments: 'CMTS', exportedNote: 'AT',
}

function data(over: Record<string, unknown> = {}) {
  return {
    manifest: { format: 'itk', formatVersion: 1, kind: 'issue', files: [] },
    people: [{ ref: 'p1', name: '<b>홍</b>' }],
    issues: [
      { ref: 'i1', code: 'S-1', title: '<img src=x onerror=alert(1)>', description: '<p>본문</p><script>alert(1)</script>', status: 'backlog', type: 'task', priority: 'high', reporter: 'p1', assignees: ['p1'], tags: ['a'], startDate: '2026-01-01', comments: [{ author: 'p1', content: '댓글 <img src=x onerror=alert(2)>', createdAt: '2026-01-02T10:00:00Z' }], ...over },
      { ref: 'i2', parentRef: 'i1', code: 'S-1-1', title: '하위', status: 'done', type: 'bug', priority: 'low', comments: [] },
    ],
  } as any
}

function host(html: string) {
  const el = document.createElement('div')
  el.innerHTML = html
  return el
}

afterEach(() => {
  document.getElementById('issue-print-root')?.remove()
  document.getElementById('issue-print-style')?.remove()
  vi.restoreAllMocks()
})

describe('buildIssuePrintHtml', () => {
  it('renders code, labels, sub-issues and comments', () => {
    const text = host(buildIssuePrintHtml(data(), labels, 'now')).textContent!
    for (const part of ['S-1', 't:task', 's:backlog', 'p:high', 'BODY', '본문', 'CMTS', 'SUBS', 'S-1-1', '하위', 'now']) expect(text).toContain(part)
  })

  it('escapes the title and names, and sanitises description and comments', () => {
    const el = host(buildIssuePrintHtml(data(), labels, 'now'))
    expect(sanitize.mock.calls.some(([h]) => h.includes('<script>'))).toBe(true)
    expect(sanitize.mock.calls.some(([h]) => h.includes('onerror=alert(2)'))).toBe(true)
    expect(el.querySelector('script')).toBeNull()
    expect(el.querySelector('[onerror]')).toBeNull()
    expect(el.querySelector('h1')!.textContent).toContain('<img src=x onerror=alert(1)>')
    expect(el.textContent).toContain('<b>홍</b>')
  })

  it('leaves out empty sections', () => {
    const el = host(buildIssuePrintHtml(data({ description: '', comments: [] }), labels, 'now'))
    expect(el.textContent).not.toContain('BODY')
  })
})

describe('printIssue', () => {
  it('prints under the given title and cleans up after printing', async () => {
    const print = vi.fn()
    vi.stubGlobal('print', print)
    window.print = print
    document.title = 'App'
    printIssue('<p>내용</p>', 'S-1 제목')
    expect(document.getElementById('issue-print-root')!.textContent).toBe('내용')
    expect(document.title).toBe('S-1 제목')
    await vi.waitFor(() => expect(print).toHaveBeenCalledTimes(1))
    window.dispatchEvent(new Event('afterprint'))
    expect(document.getElementById('issue-print-root')).toBeNull()
    expect(document.getElementById('issue-print-style')).toBeNull()
    expect(document.title).toBe('App')
  })
})
