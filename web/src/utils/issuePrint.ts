// IST-89-1: the read-only PDF of an issue. The browser's print engine produces it ("PDF로 저장"), which
// gets Korean text and layout right with no embedded fonts. Nothing here is ever imported back.
//
// Rendered into the top-level document rather than an iframe because that is the print target the
// desktop shell's webview supports.

import { marked } from 'marked'
import { joinSplitTableRows, renderMarkup, sanitizeHtml } from '@/utils/jiraMarkup'
import type { IssueExportData } from '@/utils/itkTransfer'

const ROOT_ID = 'issue-print-root'
const STYLE_ID = 'issue-print-style'

const PRINT_CSS = `
#${ROOT_ID} { display: none; }
@media print {
  body > *:not(#${ROOT_ID}) { display: none !important; }
  #${ROOT_ID} { display: block; font-size: 12px; line-height: 1.6; color: var(--neutral-900); }
  #${ROOT_ID} h1 { font-size: 20px; margin: 0 0 4px; }
  #${ROOT_ID} h2 { font-size: 14px; margin: 18px 0 6px; padding-bottom: 3px; border-bottom: 1px solid var(--neutral-200); }
  #${ROOT_ID} .ip-code { color: var(--neutral-500); }
  #${ROOT_ID} .ip-meta { display: grid; grid-template-columns: 110px 1fr; gap: 2px 8px; margin: 10px 0; }
  #${ROOT_ID} .ip-meta dt { color: var(--neutral-500); }
  #${ROOT_ID} .ip-meta dd { margin: 0; }
  #${ROOT_ID} .ip-comment { margin: 8px 0; padding: 6px 8px; border: 1px solid var(--neutral-100); break-inside: avoid; }
  #${ROOT_ID} .ip-comment-meta { color: var(--neutral-500); font-size: 11px; }
  #${ROOT_ID} .ip-sub { margin-top: 14px; }
  #${ROOT_ID} img { max-width: 100%; }
  #${ROOT_ID} pre, #${ROOT_ID} table { max-width: 100%; white-space: pre-wrap; word-break: break-word; }
}`

export interface IssuePrintLabels {
  status: (key: string) => string
  type: (key: string) => string
  priority: (key: string) => string
  reporter: string
  assignees: string
  period: string
  tags: string
  description: string
  subIssues: string
  comments: string
  exportedNote: string
}

function esc(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function renderDescription(text: string): string {
  return text ? sanitizeHtml(renderMarkup(text)) : ''
}

function renderComment(text: string): string {
  let html: string
  try {
    html = marked.parse(joinSplitTableRows(text || ''), { async: false, gfm: true, breaks: true }) as string
  } catch {
    html = esc(text)
  }
  return sanitizeHtml(html)
}

export function buildIssuePrintHtml(data: Pick<IssueExportData, 'issues' | 'people' | 'manifest'>, labels: IssuePrintLabels, generatedAt: string): string {
  const people = new Map((data.people as any[]).map((p) => [p.ref, p]))
  const name = (ref: string | null | undefined) => (ref && people.get(ref)?.name) || ''
  const root = (data.issues as any[]).find((i) => !i.parentRef)
  const subs = (data.issues as any[]).filter((i) => i.parentRef)

  const meta = (i: any) => {
    const rows: [string, string][] = [
      [labels.status(i.status), ''],
      [labels.reporter, name(i.reporter)],
      [labels.assignees, (i.assignees || []).map(name).filter(Boolean).join(', ')],
      [labels.period, [i.startDate, i.endDate].filter(Boolean).join(' ~ ')],
      [labels.tags, (i.tags || []).join(', ')],
    ]
    const head = `<dt>${esc(labels.type(i.type))}</dt><dd>${esc(labels.status(i.status))} · ${esc(labels.priority(i.priority))}</dd>`
    return `<dl class="ip-meta">${head}${rows.slice(1).filter(([, v]) => v).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`
  }

  const comments = (i: any) => (i.comments || []).length
    ? `<h2>${esc(labels.comments)}</h2>${i.comments.map((c: any) => `<div class="ip-comment"><div class="ip-comment-meta">${esc(name(c.author))} · ${esc((c.createdAt || '').slice(0, 16).replace('T', ' '))}</div>${renderComment(c.content)}</div>`).join('')}`
    : ''

  const body = (i: any) => `${meta(i)}${i.description ? `<h2>${esc(labels.description)}</h2>${renderDescription(i.description)}` : ''}${comments(i)}`

  return `<h1><span class="ip-code">${esc(root.code)}</span> ${esc(root.title)}</h1>${body(root)}${
    subs.length ? `<h2>${esc(labels.subIssues)}</h2>${subs.map((s) => `<div class="ip-sub"><strong><span class="ip-code">${esc(s.code)}</span> ${esc(s.title)}</strong>${body(s)}</div>`).join('')}` : ''
  }<p class="ip-code">${esc(labels.exportedNote)} ${esc(generatedAt)}</p>`
}

export function printIssue(html: string, docTitle: string): void {
  document.getElementById(ROOT_ID)?.remove()
  document.getElementById(STYLE_ID)?.remove()
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = PRINT_CSS
  document.head.appendChild(style)
  const root = document.createElement('div')
  root.id = ROOT_ID
  root.innerHTML = html
  document.body.appendChild(root)

  const previousTitle = document.title
  document.title = docTitle
  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup)
    document.title = previousTitle
    root.remove()
    style.remove()
  }
  window.addEventListener('afterprint', cleanup)

  // Images must have loaded for the print snapshot, but one that never answers must not block it.
  const images = [...root.querySelectorAll('img')]
  const settled = Promise.all(images.map((img) => (img.complete ? null : new Promise((r) => { img.onload = r; img.onerror = r }))))
  Promise.race([settled, new Promise((r) => setTimeout(r, 3000))]).then(() => window.print())
}
