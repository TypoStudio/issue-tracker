// Tidying an issue draft with the user's own runner (RLY-5-106).
//
// The pure half: which runner answers, what it is asked, and how its answer is read back. The
// screen's half — uploading, calling, previewing — is `useIssueDraftAgent`.

import type { ProjectMapping, SessionSettings } from '@/agent/transport/AgentTransport'

export interface DraftAttachment {
  name: string
  mime: string
  /** Sent to the runner as a file it can open, rather than only named. */
  sent: boolean
}

export interface DraftInput {
  typeKey: string
  typeLabel: string
  projectName: string
  title: string
  /** The editor's HTML. */
  descriptionHtml: string
  attachments: DraftAttachment[]
}

export interface DraftProposal {
  title: string
  /** Markdown, as the runner wrote it. */
  description: string
}

/** Which runner a project's drafts go to, and with which model. */
export interface DraftRunner {
  runnerId: string
  model: string
}

/**
 * The project's mapped runner, else the session default (the user's rule for this feature).
 *
 * A model comes only with the mapping that named it — a default model belongs to that runner, and
 * carrying it to the session default would ask one runner for another's model. A runner id that is
 * no longer registered is not a choice: deleting a runner leaves mappings and settings pointing at
 * nothing, and asking a ghost fails in a way that says nothing useful.
 */
export function draftRunnerFor(args: {
  mappings: ProjectMapping[]
  prefix: string
  orgId: string
  settings: Pick<SessionSettings, 'defaultRunnerId'> | null
  runnerIds: string[]
}): DraftRunner | null {
  const known = (id?: string | null): id is string => !!id && args.runnerIds.includes(id)
  const mapping = args.mappings.find((m) => m.prefix === args.prefix && m.orgId === args.orgId)
  if (known(mapping?.defaultRunnerId)) {
    return { runnerId: mapping!.defaultRunnerId!, model: mapping!.defaultModel || '' }
  }
  const fallback = args.settings?.defaultRunnerId
  return known(fallback) ? { runnerId: fallback, model: '' } : null
}

/**
 * How hard the runner should think about this draft (RLY-5-112).
 *
 * A rewrite is not a puzzle. Measured on agy, the same short bug draft took 57.9 s at its default
 * effort — 17,295 tokens of thinking — and 11.8 s at `low`, with an answer as good. So a short,
 * text-only draft is `low`. Screenshots or a long draft are `medium`: there is something to read
 * there, but still nothing to deliberate over.
 */
export const LOW_EFFORT_MAX_CHARS = 1500

export function draftEffort(input: { title: string; descriptionHtml: string; images: number }): 'low' | 'medium' {
  const length = input.title.length + htmlToPlain(input.descriptionHtml).length
  return input.images === 0 && length <= LOW_EFFORT_MAX_CHARS ? 'low' : 'medium'
}

/**
 * What each issue type's description is made of. Custom types (an org can add its own) get the
 * general shape rather than a guess at what their name means.
 */
const SECTIONS: Record<string, string> = {
  bug: 'a one-line summary; steps to reproduce (numbered); expected result; actual result; environment (only if the draft or an attachment says it)',
  feature: 'background (the problem or need); the proposal; acceptance criteria as a checklist',
  improvement: 'how it works today; what is wrong with that; the proposed change; the expected benefit',
  task: 'the goal; the work items as a checklist; when it is done',
}
const GENERAL = 'a clear summary; the details; next steps (only if implied)'

export function buildDraftPrompt(input: DraftInput): string {
  const sections = SECTIONS[input.typeKey] ?? GENERAL
  const sent = input.attachments.filter((a) => a.sent)
  const named = input.attachments.filter((a) => !a.sent)
  const lines = [
    'You are tidying up a draft issue for an issue tracker. Rewrite it so a teammate can act on it.',
    '',
    `Issue type: ${input.typeLabel} (${input.typeKey})`,
    input.projectName ? `Project: ${input.projectName}` : '',
    '',
    'Rules:',
    `- Structure the description as: ${sections}. Use markdown headings and lists.`,
    '- Write in the same language as the draft. If the draft has no text, write in Korean.',
    '- Do not invent facts. Where a section needs something the draft and attachments do not say, write a short placeholder asking for it.',
    '- Keep every link, @mention, issue code, error message and number from the draft exactly as written.',
    '- The title is one short line (at most 80 characters) with no type prefix such as "[Bug]".',
    sent.length ? '- Open the attached images and use what they show (screens, error text, values).' : '',
    '- Do not run commands, edit files or use any tool other than reading the attached files.',
    '',
    'Answer with ONLY a JSON object and nothing else: {"title": "…", "description": "…markdown…"}',
    '',
    '--- Draft title ---',
    input.title.trim() || '(empty)',
    '--- Draft description ---',
    htmlToPlain(input.descriptionHtml) || '(empty)',
  ]
  if (sent.length || named.length) {
    lines.push('--- Attachments ---')
    for (const a of sent) lines.push(`- ${a.name} (${a.mime}, attached)`)
    for (const a of named) lines.push(`- ${a.name} (${a.mime || 'file'}, not attached — name only)`)
  }
  return lines.filter((line, i, all) => line !== '' || all[i - 1] !== '').join('\n')
}

/**
 * The runner's answer, if it is the object that was asked for.
 *
 * The whole reply is tried before a fenced block: a description is markdown and may itself contain
 * a code fence, which would cut a fence-first match short.
 */
export function parseDraftReply(text: string): DraftProposal | null {
  const candidates = [text]
  const fenced = /```(?:json)?\s*\n([\s\S]*)\n```/i.exec(text)
  if (fenced?.[1]) candidates.push(fenced[1])
  for (const candidate of candidates) {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start < 0 || end <= start) continue
    try {
      const value = JSON.parse(candidate.slice(start, end + 1)) as Record<string, unknown>
      const title = typeof value.title === 'string' ? value.title.trim() : ''
      const description = typeof value.description === 'string' ? value.description.trim() : ''
      if (title || description) return { title, description }
    } catch {
      // Not this candidate.
    }
  }
  return null
}

/** The editor's HTML as text a model reads well: blocks on their own lines, list items marked. */
export function htmlToPlain(html: string): string {
  if (!html.trim()) return ''
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
  doc.querySelectorAll('li').forEach((li) => li.prepend('- '))
  doc.querySelectorAll('img').forEach((img) => img.replaceWith(`[image: ${img.getAttribute('alt') || 'inline'}]`))
  doc
    .querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, pre, blockquote, tr')
    .forEach((el) => el.append('\n'))
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
}
