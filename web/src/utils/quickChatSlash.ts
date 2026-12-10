// Slash commands for 빠른 대화. Pure parsing only — the palette owns the side effects, and both
// input surfaces (the palette's own input and the work dialog it hosts) route through it.

export type SlashCommand = 'new' | 'issue' | 'write' | 'help' | 'doc' | 'runner' | 'history' | 'win'

/** Listed in this order by /help. `usage` is literal syntax; the description comes from i18n. */
export const SLASH_COMMANDS: { cmd: SlashCommand; names: string[]; usage: string }[] = [
  { cmd: 'new', names: ['new', 'clear'], usage: '/new, /clear' },
  { cmd: 'issue', names: ['issue'], usage: '/issue <DEV-123 | 123>' },
  { cmd: 'write', names: ['write', 'create'], usage: '/write, /create [title | content]' },
  { cmd: 'doc', names: ['doc'], usage: '/doc <DEV-1>' },
  { cmd: 'runner', names: ['runner'], usage: '/runner [name]' },
  { cmd: 'history', names: ['history'], usage: '/history' },
  { cmd: 'win', names: ['win'], usage: '/win [grid | vert | off | close]' },
  { cmd: 'help', names: ['help'], usage: '/help' },
]

const BY_NAME = new Map(SLASH_COMMANDS.flatMap((c) => c.names.map((n) => [n, c.cmd] as const)))

/**
 * A line is a command only when it is `/` + a known command name, then whitespace or the end.
 * Anything else — `/path/to/file`, `/tmp 아래 로그 봐줘`, a typo like `/hlep` — is an ordinary
 * message and goes to the agent, so pasting a path never gets swallowed here. The cost is that a
 * mistyped command reaches the agent instead of an error; /help lists the real ones.
 */
export function parseSlash(line: string): { cmd: SlashCommand; arg: string } | null {
  const m = /^\/([A-Za-z]+|[\u3131-\u318E\uAC00-\uD7A3]+)(?:\s+([\s\S]*))?$/.exec(line.trim())
  if (!m) return null
  const cmd = BY_NAME.get(hangulToKeys(m[1] ?? '').toLowerCase())
  return cmd ? { cmd, arg: (m[2] || '').trim() } : null
}

// A command typed with the Korean IME still on arrives as Hangul — `/new` as `/ㅜㄷㅈ`, `/write` as
// `/ㅈ걋ㄷ`. Map it back to the keys that were pressed (2-set layout) so the name still matches.
const KEY: Record<string, string> = {
  ㅂ: 'q', ㅈ: 'w', ㄷ: 'e', ㄱ: 'r', ㅅ: 't', ㅛ: 'y', ㅕ: 'u', ㅑ: 'i', ㅐ: 'o', ㅔ: 'p',
  ㅁ: 'a', ㄴ: 's', ㅇ: 'd', ㄹ: 'f', ㅎ: 'g', ㅗ: 'h', ㅓ: 'j', ㅏ: 'k', ㅣ: 'l',
  ㅋ: 'z', ㅌ: 'x', ㅊ: 'c', ㅍ: 'v', ㅠ: 'b', ㅜ: 'n', ㅡ: 'm',
  ㅃ: 'Q', ㅉ: 'W', ㄸ: 'E', ㄲ: 'R', ㅆ: 'T', ㅒ: 'O', ㅖ: 'P',
  ㅘ: 'hk', ㅙ: 'ho', ㅚ: 'hl', ㅝ: 'nj', ㅞ: 'np', ㅟ: 'nl', ㅢ: 'ml',
  ㄳ: 'rt', ㄵ: 'sw', ㄶ: 'sg', ㄺ: 'fr', ㄻ: 'fa', ㄼ: 'fq', ㄽ: 'ft', ㄾ: 'fx', ㄿ: 'fv', ㅀ: 'fg', ㅄ: 'qt',
}
const INITIAL = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'
const MEDIAL = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'
const FINAL = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ'

export function hangulToKeys(s: string): string {
  let out = ''
  for (const ch of s) {
    const i = ch.charCodeAt(0) - 0xac00
    if (i >= 0 && i < 11172) {
      const t = FINAL[i % 28] ?? ' '
      out += (KEY[INITIAL[Math.floor(i / 588)] ?? ''] ?? '') + (KEY[MEDIAL[Math.floor((i % 588) / 28)] ?? ''] ?? '')
      if (t !== ' ') out += KEY[t] ?? ''
    } else {
      out += KEY[ch] ?? ch
    }
  }
  return out
}

export const CODE_RE = /^[A-Za-z]{1,10}-\d+(?:-\d+)*$/

/**
 * `/issue` argument → issue code. A bare number takes the current project's prefix.
 * 'needPrefix' when there is a number but no project to put in front of it.
 */
export function resolveIssueCode(arg: string, prefix?: string | null): string | 'needPrefix' | null {
  const a = arg.trim()
  if (CODE_RE.test(a)) return a.toUpperCase()
  if (/^\d+(?:-\d+)*$/.test(a)) return prefix ? `${prefix.toUpperCase()}-${a}` : 'needPrefix'
  return null
}

/** `/write` argument: before the first `|` is the title, after it the description. */
export function splitTitle(arg: string): { title: string; description: string } {
  const i = arg.indexOf('|')
  if (i < 0) return { title: arg.trim(), description: '' }
  return { title: arg.slice(0, i).trim(), description: arg.slice(i + 1).trim() }
}

/** Exact id/label first, then a case-insensitive prefix of either. */
export function matchRunner<R extends { id: string; label: string }>(runners: R[], q: string): R | null {
  const k = q.trim().toLowerCase()
  if (!k) return null
  return (
    runners.find((r) => r.id.toLowerCase() === k || r.label.toLowerCase() === k) ??
    runners.find((r) => r.id.toLowerCase().startsWith(k) || r.label.toLowerCase().startsWith(k)) ??
    null
  )
}

export type WinAction = 'toggle' | 'grid' | 'columns' | 'off' | 'close'

export function winAction(arg: string): WinAction | null {
  switch (arg.trim().toLowerCase()) {
    case '': return 'toggle'
    case 'grid': case 'tile': return 'grid'
    case 'vert': case 'vertical': case 'col': case 'columns': return 'columns'
    case 'off': case 'reset': return 'off'
    case 'close': return 'close'
    default: return null
  }
}

/** What a handled command leaves on screen: nothing, a list (help, runners) or an error. */
export interface SlashNote {
  lines: string[]
  error?: boolean
}
