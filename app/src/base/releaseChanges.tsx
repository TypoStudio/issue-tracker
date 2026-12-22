// What a release changed, as the screens show it: the update offer's window (`screens/Update.tsx`) and the
// settings window's 업데이트 card. The changes come from the update manifest, written for a
// GitHub release page: a title, then one `### <lang>` section per language, each a Markdown list whose
// items lead with a `**bold**` name. Shown as published they read as markup — `### ko`, `**`, and
// every language one after another — so the reader's section is picked out here and drawn as what it
// means: a list, with its emphasis.
//
// Only that little Markdown is read: headings, `- ` / `* ` list items (one level of nesting),
// paragraphs, `**bold**` and `` `code` ``. Everything is built as React elements from text — never
// HTML — so whatever the changes hold, nothing in them is markup to the page: a `<script>` in them is
// shown as the characters it is. (The changes are signed with the app, but a page has no business
// trusting what it renders on that account.) The native message box the update falls back to reads
// the same section, as plain text (`updater::changes_for`).
import type { ReactNode } from 'react'
/**
 * The reader's part of the changes: their `### <lang>` section when the changes have one per language
 * (English when theirs is missing), else all of it. The section's own heading line goes; the rest
 * is returned as written, Markdown and all, for {@link ReleaseChanges} to draw.
 */
export function changesFor(text: string, lang: string): string {
  const sections = text.split(/^###[ \t]+/m).slice(1)
  const section = (code: string) => sections.find((s) => (s.split('\n', 1)[0] ?? '').trim().toLowerCase() === code)
  const mine = section(lang) ?? section('en')
  const body = mine ? (mine.includes('\n') ? mine.slice(mine.indexOf('\n') + 1) : '') : text
  return body.trim()
}
/** The day a release was published, in the reader's language, or null when unknown. */
export function publishedOn(date: string | null | undefined, lang: string): string | null {
  if (!date) return null
  const day = new Date(date)
  return Number.isNaN(day.getTime()) ? null : day.toLocaleDateString(lang, { year: 'numeric', month: 'long', day: 'numeric' })
}
/** One list item: its text, and the items under it (one level). */
export interface ChangeItem {
  text: string
  items: string[]
}
/** What the changes are made of, in order. */
export type ChangeBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: ChangeItem[] }
/**
 * The blocks of a stretch of changes. A list item's following lines that are indented, or that run on
 * with no blank line between, belong to it; a blank line ends a paragraph but not a list, so the
 * items of one list stay one list when the changes leave room between them.
 */
export function parseChanges(text: string): ChangeBlock[] {
  const blocks: ChangeBlock[] = []
  let paragraph: string[] = []
  let list: ChangeItem[] | null = null
  // Whether the line before was blank: a plain line after it starts a paragraph rather than running on.
  let gap = false
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') })
    paragraph = []
  }
  const endList = () => {
    if (list?.length) blocks.push({ kind: 'list', items: list })
    list = null
  }
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) {
      endParagraph()
      gap = true
      continue
    }
    const heading = /^\s*#{1,6}[ \t]+(.*)$/.exec(line)
    if (heading) {
      endParagraph()
      endList()
      const title = heading[1]!.replace(/[ \t]#+$/, '').trim()
      if (title) blocks.push({ kind: 'heading', text: title })
      gap = false
      continue
    }
    const item = /^(\s*)[-*+][ \t]+(.*)$/.exec(line)
    if (item) {
      endParagraph()
      const nested = item[1]!.replace(/\t/g, '  ').length >= 2
      const open: ChangeItem[] = list ?? (list = [])
      const last = open[open.length - 1]
      if (nested && last) last.items.push(item[2]!.trim())
      else open.push({ text: item[2]!.trim(), items: [] })
      gap = false
      continue
    }
    const open: ChangeItem[] | null = list
    const last = open?.[open.length - 1]
    if (last && (!gap || /^\s/.test(line))) {
      // The item's text goes on: onto its last sub-item if it has one, else onto itself.
      const sub = last.items.length - 1
      if (sub >= 0) last.items[sub] = `${last.items[sub]} ${line.trim()}`
      else last.text = `${last.text} ${line.trim()}`
      gap = false
      continue
    }
    endList()
    paragraph.push(line.trim())
    gap = false
  }
  endParagraph()
  endList()
  return blocks
}
/** A line's `**bold**` and `` `code` `` as elements; the rest as text. An unmatched marker stays as typed. */
export function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const pattern = /\*\*(.+?)\*\*|`([^`]+)`/g
  let at = 0
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push(text.slice(at, m.index))
    out.push(m[1] !== undefined ? <strong key={m.index}>{m[1]}</strong> : <code key={m.index}>{m[2]}</code>)
    at = m.index + m[0].length
  }
  if (at < text.length) out.push(text.slice(at))
  return out
}
/**
 * The reader's section of `text` ({@link changesFor}) as headings, paragraphs and lists. `null` when
 * there is nothing in it to show.
 */
export function ReleaseChanges({ text, lang, className }: { text: string; lang: string; className?: string }) {
  const blocks = parseChanges(changesFor(text, lang))
  if (!blocks.length) return null
  return (
    <div className={className ? `release-changes ${className}` : 'release-changes'} data-testid="release-changes">
      {blocks.map((block, i) =>
        block.kind === 'heading' ? (
          <p key={i} className="release-changes-heading">
            {inline(block.text)}
          </p>
        ) : block.kind === 'paragraph' ? (
          <p key={i}>{inline(block.text)}</p>
        ) : (
          <ul key={i}>
            {block.items.map((item, j) => (
              <li key={j}>
                {inline(item.text)}
                {item.items.length > 0 && (
                  <ul>
                    {item.items.map((sub, k) => (
                      <li key={k}>{inline(sub)}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        ),
      )}
    </div>
  )
}
