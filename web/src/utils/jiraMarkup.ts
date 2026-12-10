// Converts Jira wiki markup to HTML. Existing HTML is preserved.
// Supported: h1-h6, {code[:lang]}, {noformat}, {quote}, bq., ||table||, [text|url], [url], {{mono}}, ----

import { marked } from 'marked'
import DOMPurify from 'dompurify'

// CommonMark + GFM, preserve line breaks as <br>. Same settings as AgentChatDialog.
marked.use({ gfm: true, breaks: true })

// Bodies and comments render user-supplied HTML through v-html, so sanitizing is the only line of defense against XSS.
// (The edge WAF's XSS rule both false-positives on legitimate rich text and only inspects the start of the body, so it can be bypassed —
//  the defense has to live at render time.) It strips script tags, on* handlers and javascript: URLs while
// preserving legitimate markup such as tables and mention spans. target is kept, since comment external links use _blank.
export function sanitizeHtml(html: string): string {
  if (!html) return html
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] })
}

// A GFM table has to be one unbroken block. Bodies written by an agent often arrive with a blank
// line between every row, and marked then reads each row as its own paragraph — the table renders as
// a column of `| a | b |` lines. Dropping the blank runs that sit between two pipe rows restores it.
// Fenced code is left alone; blank lines are content there.
export function joinSplitTableRows(md: string): string {
  const lines = md.split('\n')
  const isRow = (l?: string) => !!l && /^\s*\|.*\|\s*$/.test(l)
  const out: string[] = []
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (/^\s*(?:```|~~~)/.test(line)) inFence = !inFence
    if (!inFence && line.trim() === '') {
      let j = i
      while (j < lines.length && lines[j]!.trim() === '') j++
      if (isRow(out[out.length - 1]) && isRow(lines[j])) { i = j - 1; continue }
    }
    out.push(line)
  }
  return out.join('\n')
}

export function markdownToHtml(input: string): string {
  if (!input) return input
  try {
    // breaks: turn even a single newline into <br> — in an issue body, the line breaks the author typed should show as typed.
    const html = marked.parse(joinSplitTableRows(input), { async: false, breaks: true }) as string
    return linkIssueCodes(html)
  } catch {
    return linkIssueCodes(escapeHtml(input))
  }
}

// Apply a transform function only to text nodes, leaving HTML tag/attribute regions untouched.
function applyInlineOutsideTags(html: string, fn: (t: string) => string): string {
  const parts = html.split(/(<[^>]+>)/g)
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) parts[i] = fn(parts[i] ?? '')
  }
  return parts.join('')
}

// Convert `[[FON-123]]` / `[[FON-123-1]]` patterns to the single-issue route (/issue/:code).
// Does not touch HTML tag/attribute regions.
const ISSUE_CODE_RX = /\[\[([A-Z][A-Z0-9]*-\d+(?:-\d+)?)\]\]/g
export function linkIssueCodes(html: string): string {
  return applyInlineOutsideTags(html, (t) =>
    t.replace(ISSUE_CODE_RX, (_, code) => `<a class="mention-issue" href="/issue/${code}">${code}</a>`)
  )
}

// Bare `FON-123` / `FON-123-1` codes, as agents write them. Only prefixes of real projects link,
// so `UTF-8` and `SHA-256` stay text. Text inside <pre>, <code> and existing <a> is left alone.
const BARE_ISSUE_CODE_RX = /(?<![\w-])([A-Z][A-Z0-9]*)-\d+(?:-\d+)?(?![\w-])/g
const NO_LINK_TAGS = new Set(['a', 'pre', 'code'])
export function linkBareIssueCodes(html: string, prefixes: Iterable<string>): string {
  const known = new Set(Array.from(prefixes, (p) => p.toUpperCase()))
  if (!html || !known.size) return html
  const parts = html.split(/(<[^>]+>)/g)
  let depth = 0
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? ''
    if (i % 2 === 1) {
      const tag = /^<(\/?)([a-z0-9]+)/i.exec(part)
      if (tag && NO_LINK_TAGS.has(tag[2]!.toLowerCase())) depth = Math.max(0, depth + (tag[1] ? -1 : 1))
      continue
    }
    if (depth) continue
    parts[i] = part.replace(BARE_ISSUE_CODE_RX, (code, prefix: string) =>
      known.has(prefix) ? `<a class="mention-issue" href="/issue/${code}" data-issue-code="${code}">${code}</a>` : code
    )
  }
  return parts.join('')
}

// Jira-specific syntax — excludes patterns that could accidentally match in Markdown.
//   h1.~h6. / bq. / ----(4+) / {code|quote|noformat} : line start
//   [text|http(s)://...]                              : Jira link (pipe + scheme required)
//   ||header||                                        : table row (line start, wrapped in ||)
// Note: `{{mono}}` is excluded from detection because it conflicts with template variables inside Markdown inline code.
const JIRA_PATTERNS: RegExp[] = [
  /(?:^|\n)\s*h[1-6]\.\s/,
  /(?:^|\n)\s*bq\.\s/,
  /(?:^|\n)\s*-{4,}\s*(?:\n|$)/,
  /(?:^|\n)\s*\{(?:code|quote|noformat)(?::[^}\n]+)?\}/,
  /\[[^\]\n|]+\|https?:\/\/[^\]\n]+\]/,
  /(?:^|\n)\s*\|{2}[^\n|]+\|{2}/,
]

// Strong Markdown signals — if any are present, Markdown takes priority.
//   #~###### heading / - or * or number. list / > blockquote / ``` code fence / [text](url) link / **bold**
const MARKDOWN_PATTERNS: RegExp[] = [
  /(?:^|\n)#{1,6}\s/,
  /(?:^|\n)\s*(?:[-*+]\s|\d+\.\s)/,
  /(?:^|\n)\s*>\s/,
  /```/,
  /\[[^\]\n]+\]\([^)\n]+\)/,
  /(?<!\w)\*\*[^*\n]+\*\*(?!\w)/,
  // GFM table: a header row (with pipes) followed by a separator line (|---|---|)
  /(?:^|\n)[^\n]*\|[^\n]*\n[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*(?:\n|$)/,
]

export function hasJiraSyntax(input: string): boolean {
  return JIRA_PATTERNS.some(re => re.test(input))
}

export function hasMarkdownSyntax(input: string): boolean {
  return MARKDOWN_PATTERNS.some(re => re.test(input))
}

// HTML → Markdown (simple converter focused on tags produced by RichEditor)
export function htmlToMarkdown(html: string): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(`<div id="__rt-root">${html}</div>`, 'text/html')
  const root = doc.getElementById('__rt-root')
  if (!root) return html
  return walkToMd(root).replace(/\n{3,}/g, '\n\n').trim()
}

function walkToMd(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || ''
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as HTMLElement
  const tag = el.tagName.toLowerCase()
  const inner = () => Array.from(el.childNodes).map(walkToMd).join('')
  switch (tag) {
    case 'br': return '  \n'
    case 'p': case 'div': return inner() + '\n\n'
    case 'strong': case 'b': return `**${inner()}**`
    case 'em': case 'i': return `*${inner()}*`
    case 's': case 'del': case 'strike': return `~~${inner()}~~`
    case 'code':
      return el.parentElement?.tagName.toLowerCase() === 'pre'
        ? (el.textContent || '')
        : `\`${el.textContent || ''}\``
    case 'pre': {
      const codeEl = el.querySelector('code')
      const lang = codeEl?.className.match(/language-(\S+)/)?.[1] || ''
      const body = (codeEl?.textContent ?? el.textContent ?? '').replace(/\n+$/, '')
      return `\n\`\`\`${lang}\n${body}\n\`\`\`\n\n`
    }
    case 'blockquote':
      return inner().trim().split('\n').map(l => `> ${l}`).join('\n') + '\n\n'
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      return `${'#'.repeat(parseInt(tag[1]!, 10))} ${inner().trim()}\n\n`
    case 'ul': {
      const items = Array.from(el.children).filter(c => c.tagName.toLowerCase() === 'li')
      return items.map(li => `- ${walkToMd(li).trim().replace(/\n/g, '\n  ')}`).join('\n') + '\n\n'
    }
    case 'ol': {
      const items = Array.from(el.children).filter(c => c.tagName.toLowerCase() === 'li')
      return items.map((li, i) => `${i + 1}. ${walkToMd(li).trim().replace(/\n/g, '\n   ')}`).join('\n') + '\n\n'
    }
    case 'li': return inner()
    case 'a': {
      const href = el.getAttribute('href') || ''
      const text = inner()
      return href ? `[${text}](${href})` : text
    }
    case 'img': {
      const src = el.getAttribute('src') || ''
      const alt = el.getAttribute('alt') || ''
      return `![${alt}](${src})`
    }
    case 'table': {
      const rows = Array.from(el.querySelectorAll('tr'))
      if (!rows.length) return inner()
      const cellText = (c: Element) => walkToMd(c).replace(/\s+/g, ' ').trim() || ' '
      const lines: string[] = []
      rows.forEach((tr, i) => {
        const cells = Array.from(tr.children).filter(c => /^t[dh]$/i.test(c.tagName)).map(cellText)
        lines.push(`| ${cells.join(' | ')} |`)
        if (i === 0) lines.push(`| ${cells.map(() => '---').join(' | ')} |`)
      })
      return '\n' + lines.join('\n') + '\n\n'
    }
    case 'hr': return '\n---\n\n'
    default: return inner()
  }
}

// HTML → Jira wiki markup
export function htmlToJira(html: string): string {
  if (!html) return ''
  const doc = new DOMParser().parseFromString(`<div id="__rt-root">${html}</div>`, 'text/html')
  const root = doc.getElementById('__rt-root')
  if (!root) return html
  return walkToJira(root).replace(/\n{3,}/g, '\n\n').trim()
}

function walkToJira(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || ''
  if (node.nodeType !== Node.ELEMENT_NODE) return ''
  const el = node as HTMLElement
  const tag = el.tagName.toLowerCase()
  const inner = () => Array.from(el.childNodes).map(walkToJira).join('')
  switch (tag) {
    case 'br': return '\n'
    case 'p': case 'div': return inner() + '\n\n'
    case 'strong': case 'b': return `*${inner()}*`
    case 'em': case 'i': return `_${inner()}_`
    case 's': case 'del': case 'strike': return `-${inner()}-`
    case 'code':
      return el.parentElement?.tagName.toLowerCase() === 'pre'
        ? (el.textContent || '')
        : `{{${el.textContent || ''}}}`
    case 'pre': {
      const codeEl = el.querySelector('code')
      const lang = codeEl?.className.match(/language-(\S+)/)?.[1] || ''
      const body = (codeEl?.textContent ?? el.textContent ?? '').replace(/\n+$/, '')
      return `\n{code${lang ? `:${lang}` : ''}}\n${body}\n{code}\n\n`
    }
    case 'blockquote':
      return `\n{quote}\n${inner().trim()}\n{quote}\n\n`
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
      return `${tag}. ${inner().trim()}\n\n`
    case 'ul': {
      const items = Array.from(el.children).filter(c => c.tagName.toLowerCase() === 'li')
      return items.map(li => `* ${walkToJira(li).trim()}`).join('\n') + '\n\n'
    }
    case 'ol': {
      const items = Array.from(el.children).filter(c => c.tagName.toLowerCase() === 'li')
      return items.map(li => `# ${walkToJira(li).trim()}`).join('\n') + '\n\n'
    }
    case 'li': return inner()
    case 'a': {
      const href = el.getAttribute('href') || ''
      const text = inner()
      return href ? `[${text}|${href}]` : text
    }
    case 'img': {
      const src = el.getAttribute('src') || ''
      return `!${src}!`
    }
    case 'table': {
      const rows = Array.from(el.querySelectorAll('tr'))
      if (!rows.length) return inner()
      const cellText = (c: Element) => walkToJira(c).replace(/\s+/g, ' ').trim() || ' '
      const lines = rows.map(tr => {
        const cells = Array.from(tr.children).filter(c => /^t[dh]$/i.test(c.tagName))
        const isHeader = cells.length > 0 && cells.every(c => c.tagName.toLowerCase() === 'th')
        const sep = isHeader ? '||' : '|'
        return sep + cells.map(cellText).join(sep) + sep
      })
      return '\n' + lines.join('\n') + '\n\n'
    }
    case 'hr': return '\n----\n\n'
    default: return inner()
  }
}

export function renderMarkup(input: string): string {
  if (!input) return input
  // Markdown takes priority when signals are present — prevents inline tokens like `{{var}}` from being misread as Jira.
  if (hasMarkdownSyntax(input)) return sanitizeHtml(markdownToHtml(input))
  // Convert to Jira only when Jira-specific syntax is unambiguous.
  if (hasJiraSyntax(input)) return sanitizeHtml(jiraToHtml(input))
  // Neither. HTML saved by RichEditor passes through untouched, but plain text with no tags at all
  // (a body filed through MCP or the API, say) would lose its newlines entirely — so escape it and restore them as <br>.
  if (!/<[a-z!/]/i.test(input)) return sanitizeHtml(linkIssueCodes(escapeHtml(input).replace(/\r?\n/g, '<br>')))
  return sanitizeHtml(linkIssueCodes(input))
}

// Replaces @username mentions with .mention-tag spans (avatar + name). Only registered usernames get tagged.
// Shared by comments (IssueDetailModal) and bodies (IssueDetailContent). To avoid matching inside HTML
// attributes or tags, only an @name at the start of a line or after whitespace or '>' matches.
// users: an array of user objects ({name,color?,photoUrl?}), or just names (a Set or array — no avatars then).
type MentionUser = { name: string; color?: string | null; photoUrl?: string | null }
export function highlightMentions(html: string, users: MentionUser[] | Set<string> | string[]): string {
  const byName = new Map<string, MentionUser>()
  if (users instanceof Set) users.forEach(n => byName.set(n, { name: n }))
  else for (const u of users) typeof u === 'string' ? byName.set(u, { name: u }) : byName.set(u.name, u)
  // Comments (marked's output) never pass through renderMarkup, so this is where they get sanitized.
  // The mention spans below interpolate profile values (photoUrl/color), so the result is sanitized *after* substitution.
  if (!byName.size) return sanitizeHtml(html)
  return sanitizeHtml(html.replace(/(^|[\s>])@([^\s<@]+)/g, (m, prefix, name) => {
    const u = byName.get(name)
    if (!u) return m
    const ava = u.photoUrl
      ? `<img class="mention-ava" src="${u.photoUrl}" alt="">`
      : `<span class="mention-ava mention-ava-letter" style="background:${u.color || 'var(--neutral-400)'}">${name.charAt(0)}</span>`
    return `${prefix}<span class="mention-tag" data-mention="${name}">${ava}${name}</span>`
  }))
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;')
}

export function jiraToHtml(input: string): string {
  if (!input) return input
  // Normalize <br> / <p> tags → \n for line-based Jira parsing
  // Prevents a bug where </p><p> boundaries with no \n in mixed HTML cause [^\n]+ to consume the next paragraph
  // Replace tags only, without \s* — using \s* would swallow surrounding \n and erase paragraph boundaries
  let s = input.replace(/<br\s*\/?>/gi, '\n')
  s = s.replace(/<\/p>/gi, '\n')
  s = s.replace(/<p[^>]*>/gi, '')

  // Code block {code[:lang]}...{code}
  s = s.replace(/\{code(?::([^}]+))?\}([\s\S]*?)\{code\}/g, (_, lang, body) => {
    const cls = lang ? ` class="language-${(String(lang).split('|')[0] || '').trim()}"` : ''
    return `\n<pre><code${cls}>${escapeHtml(String(body).replace(/^\n+|\n+$/g, ''))}</code></pre>\n`
  })

  // noformat
  s = s.replace(/\{noformat\}([\s\S]*?)\{noformat\}/g, (_, body) => {
    return `\n<pre>${escapeHtml(String(body).replace(/^\n+|\n+$/g, ''))}</pre>\n`
  })

  // Blockquote {quote}...{quote}
  s = s.replace(/\{quote\}([\s\S]*?)\{quote\}/g, (_, body) => {
    return `\n<blockquote>${String(body).trim()}</blockquote>\n`
  })

  // Headers h1. ~ h6. (at line start or immediately after an HTML tag)
  for (let i = 6; i >= 1; i--) {
    const re = new RegExp(`(^|\\n|>)\\s*h${i}\\.\\s*([^\\n<]+)`, 'g')
    s = s.replace(re, `$1<h${i}>$2</h${i}>`)
  }

  // bq. blockquote paragraph
  s = s.replace(/(^|\n|>)\s*bq\.\s*([^\n<]+)/g, '$1<blockquote>$2</blockquote>')

  // Horizontal rule ----
  s = s.replace(/(^|\n|>)\s*-{4,}(?=\n|<|$)/g, '$1<hr>')

  // Table — ||header||header|| / |cell|cell| line blocks
  s = s.replace(/((?:^|\n|>)\s*\|{1,2}[^\n<]+\|{1,2}(?:\n\|{1,2}[^\n<]+\|{1,2})*)/g, (block) => {
    const lead = block.match(/^[\n>\s]*/)?.[0] || ''
    const rest = block.slice(lead.length)
    const rows = rest.trim().split('\n')
    const out: string[] = ['<table class="jira-table">']
    for (const row of rows) {
      const header = row.trim().startsWith('||')
      const sep = header ? '||' : '|'
      const cells = row.trim().split(sep).slice(1, -1)
      const tag = header ? 'th' : 'td'
      out.push('<tr>' + cells.map(c => `<${tag}>${c.trim()}</${tag}>`).join('') + '</tr>')
    }
    out.push('</table>')
    return lead + out.join('') + '\n'
  })

  // Link [text|url]
  s = s.replace(/\[([^\]|\n]+)\|(https?:\/\/[^\]\n]+)\]/g, (_, text, url) =>
    `<a href="${url}" target="_blank" rel="noopener">${text}</a>`)
  // Link [url]
  s = s.replace(/\[(https?:\/\/[^\]\n]+)\]/g, (_, url) =>
    `<a href="${url}" target="_blank" rel="noopener">${url}</a>`)

  // Inline monospace {{text}}
  s = s.replace(/\{\{([^}\n]+)\}\}/g, '<code>$1</code>')

  // Jira lists: ** level2 first, then * level1
  // Use [ \t]+: \s+ includes \n and causes a bug where the next line's content is consumed
  s = s.replace(/((?:(?:^|\n)\*{2,}[ \t]+[^\n]+)+)/g, (block) => {
    const items = block.trim().split('\n').map(l => l.replace(/^\*+[ \t]+/, '').trim())
    return '\n<ul><ul>' + items.map(it => `<li>${it}</li>`).join('') + '</ul></ul>\n'
  })
  s = s.replace(/((?:(?:^|\n)\*(?!\*)[ \t]+[^\n]+)+)/g, (block) => {
    const items = block.trim().split('\n').map(l => l.replace(/^\*[ \t]+/, '').trim())
    return '\n<ul>' + items.map(it => `<li>${it}</li>`).join('') + '</ul>\n'
  })
  // Jira ordered lists: ## level2, # level1
  s = s.replace(/((?:(?:^|\n)#{2,}[ \t]+[^\n]+)+)/g, (block) => {
    const items = block.trim().split('\n').map(l => l.replace(/^#+[ \t]+/, '').trim())
    return '\n<ol><ol>' + items.map(it => `<li>${it}</li>`).join('') + '</ol></ol>\n'
  })
  s = s.replace(/((?:(?:^|\n)#(?!#)[ \t]+[^\n]+)+)/g, (block) => {
    const items = block.trim().split('\n').map(l => l.replace(/^#[ \t]+/, '').trim())
    return '\n<ol>' + items.map(it => `<li>${it}</li>`).join('') + '</ol>\n'
  })

  // Convert \n back to <br>
  s = s.replace(/\n+/g, '<br>')

  // Clean up spurious <br> tags around block elements
  s = s.replace(/<br>\s*(<(?:h[1-6]|pre|blockquote|table|hr|ul|ol)\b)/g, '$1')
  s = s.replace(/(<\/(?:h[1-6]|pre|blockquote|table|ul|ol)>)\s*<br>/g, '$1')

  s = linkIssueCodes(s)

  return s
}
