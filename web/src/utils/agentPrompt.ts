// Agent prompt rendering.
//
// Takes a sidecar template (`read_template`) and replaces `{{var}}` tokens with issue/project context.
// Semantically equivalent to the Rust-side render in the sidecar.

export interface PromptVars {
  issue: {
    code: string
    title: string
    description: string
    type: string
    status: string
  }
  project: {
    prefix: string
    sourcePath: string
    extraPrompt: string
  }
  comments: string
  parent: string
  /** Sub-issue list for the current issue (code/status/title) — useful when dispatching from a parent issue */
  subIssues: string
  /** Sibling issues sharing the same parent (when the current issue is a child) */
  siblings: string
  related: string
  mode: 'design' | 'execute'
}

export function renderTemplate(template: string, vars: PromptVars): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, dotted: string) => {
    const segs = dotted.split('.')
    let cur: any = vars
    for (const s of segs) {
      if (cur == null || typeof cur !== 'object') return ''
      cur = (cur as Record<string, unknown>)[s]
    }
    if (cur == null) return ''
    return typeof cur === 'string' ? cur : String(cur)
  })
}

/// Token-estimate (char/4) based trimming. Trims primarily from the body.
export function truncateContext(body: string, maxTokens: number, fixedChars: number): { text: string; truncated: boolean } {
  const maxChars = Math.max(0, maxTokens * 4 - fixedChars)
  if (body.length <= maxChars) return { text: body, truncated: false }
  const head = body.slice(0, maxChars)
  return {
    text: head + '\n\n…(컨텍스트가 토큰 한도를 초과하여 잘렸습니다)…',
    truncated: true,
  }
}
