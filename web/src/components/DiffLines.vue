<template>
  <div v-if="lines.length" class="dl-code">
    <div v-for="(l, i) in lines" :key="i" class="dl-line" :class="'l-' + l.kind">
      <span class="dl-no">{{ l.oldNo }}</span>
      <span class="dl-no">{{ l.newNo }}</span>
      <span class="dl-gutter">{{ l.sign }}</span>
      <code class="dl-src" v-html="l.html"></code>
    </div>
  </div>
  <!-- Nothing to show (a binary file, or a mode-only change): the caller says so. -->
  <slot v-else />
</template>

<script setup lang="ts">
// One file's unified diff, highlighted per line — shared by the source-diff popup and the Git graph.
//
// Highlighting is highlight.js, fed one line at a time rather than the whole hunk: a unified diff
// is not valid source (every line carries a leading +/-/space, and hunks skip context), so
// highlighting it as a block produces broken tokens. Per line the language guess is applied to
// the code alone and the +/- lives in the gutter, outside the highlighted text.
import { computed } from 'vue'
import hljs from 'highlight.js/lib/common'
import 'highlight.js/styles/github.css'

const props = defineProps<{
  diff: string
  /** The file's path — picks the highlighting language. */
  path: string
}>()

/** hljs language for a path, or undefined to let it guess. */
function languageOf(path: string): string | undefined {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const byExt: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    vue: 'xml', html: 'xml', xml: 'xml', svg: 'xml',
    css: 'css', scss: 'scss', less: 'less',
    json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini',
    rs: 'rust', go: 'go', py: 'python', rb: 'ruby', php: 'php', java: 'java', kt: 'kotlin',
    sh: 'bash', bash: 'bash', zsh: 'bash', sql: 'sql', md: 'markdown',
  }
  const lang = byExt[ext]
  return lang && hljs.getLanguage(lang) ? lang : undefined
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

interface DiffLine {
  kind: string
  sign: string
  html: string
  /** Line number on each side, blank where that side has no line. */
  oldNo: string
  newNo: string
}

/** Start line of each side, from `@@ -a,b +c,d @@`. */
function hunkStart(header: string): { old: number; new: number } | null {
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header)
  return m ? { old: Number(m[1]), new: Number(m[2]) } : null
}

const lines = computed<DiffLine[]>(() => {
  const raw = props.diff
  if (!raw) return []
  const lang = languageOf(props.path)
  const out: DiffLine[] = []
  // Counted from the hunk headers rather than from the file: a diff only carries the lines it
  // shows, so the numbers have to be rebuilt as the hunks are walked.
  let oldNo = 0
  let newNo = 0
  for (const line of raw.split('\n')) {
    // The file headers repeat what the pane's own header already says.
    if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
      continue
    }
    if (line.startsWith('@@')) {
      const start = hunkStart(line)
      if (start) {
        oldNo = start.old
        newNo = start.new
      }
      out.push({ kind: 'hunk', sign: '', html: escapeHtml(line), oldNo: '', newNo: '' })
      continue
    }
    const first = line.charAt(0)
    const kind = first === '+' ? 'add' : first === '-' ? 'del' : 'ctx'
    const body = line.slice(1)
    let html: string
    try {
      html = lang
        ? hljs.highlight(body, { language: lang, ignoreIllegals: true }).value
        : escapeHtml(body)
    } catch {
      html = escapeHtml(body)
    }
    out.push({
      kind,
      sign: kind === 'add' ? '+' : kind === 'del' ? '-' : '',
      html,
      // An added line exists only on the new side, a removed one only on the old.
      oldNo: kind === 'add' ? '' : String(oldNo++),
      newNo: kind === 'del' ? '' : String(newNo++),
    })
  }
  // A trailing blank from the final newline is noise.
  while (out.length && out[out.length - 1]!.kind === 'ctx' && !out[out.length - 1]!.html) out.pop()
  return out
})
</script>

<style lang="scss" scoped>
.dl-code { overflow: auto; padding: var(--space-2) 0; font-family: var(--font-mono, monospace); font-size: var(--text-xs); line-height: 1.55; }
.dl-line { display: flex; padding: 0 var(--space-3); white-space: pre; }
/* Not selectable: copying a hunk should give the source, not the source with numbers in it. */
.dl-no {
  flex-shrink: 0; width: 3.2em; padding-right: var(--space-2);
  text-align: right; color: var(--neutral-300); user-select: none;
}
.dl-gutter { flex-shrink: 0; width: 14px; color: var(--neutral-400); user-select: none; }
.dl-src { white-space: pre; }
.l-add { background: var(--success-light); }
.l-del { background: var(--danger-light); }
.l-hunk { background: var(--neutral-50); color: var(--neutral-500); }
</style>
