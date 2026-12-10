import { describe, expect, it } from 'vitest'

import { matchRunner, parseSlash, resolveIssueCode, splitTitle, winAction } from '@/utils/quickChatSlash'

describe('parseSlash', () => {
  it('parses known commands and aliases, case-insensitively', () => {
    expect(parseSlash('/new')).toEqual({ cmd: 'new', arg: '' })
    expect(parseSlash('/clear')).toEqual({ cmd: 'new', arg: '' })
    expect(parseSlash('  /ISSUE  DEV-12 ')).toEqual({ cmd: 'issue', arg: 'DEV-12' })
    expect(parseSlash('/create 제목 | 본문')).toEqual({ cmd: 'write', arg: '제목 | 본문' })
  })

  it('keeps a multi-line argument', () => {
    expect(parseSlash('/write a | line1\nline2')).toEqual({ cmd: 'write', arg: 'a | line1\nline2' })
  })

  it('leaves non-commands to the agent', () => {
    expect(parseSlash('hello')).toBeNull()
    expect(parseSlash('/path/to/file')).toBeNull()
    expect(parseSlash('/tmp 로그 봐줘')).toBeNull()
    expect(parseSlash('/newer')).toBeNull()
    expect(parseSlash('/')).toBeNull()
  })
})

describe('parseSlash with the Korean IME on', () => {
  it('reads a Hangul-typed name as the keys pressed', () => {
    expect(parseSlash('/ㅜㄷㅈ')).toEqual({ cmd: 'new', arg: '' })
    expect(parseSlash('/ㅑㄴ녀ㄷ 123')).toEqual({ cmd: 'issue', arg: '123' })
    expect(parseSlash('/ㅈ걋ㄷ 제목 | 내용')).toEqual({ cmd: 'write', arg: '제목 | 내용' })
    expect(parseSlash('/ㅗ디ㅔ')).toEqual({ cmd: 'help', arg: '' })
    expect(parseSlash('/쟈ㅜ ㅎ걍')).toEqual({ cmd: 'win', arg: 'ㅎ걍' })
  })
  it('leaves ordinary Korean after a slash to the agent', () => {
    expect(parseSlash('/안녕')).toBeNull()
  })
})

describe('resolveIssueCode', () => {
  it('takes a full code as is', () => {
    expect(resolveIssueCode('dev-123', 'IST')).toBe('DEV-123')
    expect(resolveIssueCode('DEV-1-2')).toBe('DEV-1-2')
  })
  it('prefixes a bare number with the current project', () => {
    expect(resolveIssueCode('42', 'ist')).toBe('IST-42')
    expect(resolveIssueCode('42-1', 'IST')).toBe('IST-42-1')
    expect(resolveIssueCode('42')).toBe('needPrefix')
  })
  it('rejects anything else', () => {
    expect(resolveIssueCode('')).toBeNull()
    expect(resolveIssueCode('foo')).toBeNull()
  })
})

describe('splitTitle', () => {
  it('splits on the first pipe', () => {
    expect(splitTitle('제목 | 본문 | 더')).toEqual({ title: '제목', description: '본문 | 더' })
    expect(splitTitle('제목만')).toEqual({ title: '제목만', description: '' })
    expect(splitTitle('')).toEqual({ title: '', description: '' })
  })
})

describe('matchRunner', () => {
  const runners = [
    { id: 'claude', label: 'Claude Code' },
    { id: 'codex', label: 'Codex CLI' },
    { id: 'claude-2', label: 'Claude (work)' },
  ]
  it('prefers an exact id or label', () => {
    expect(matchRunner(runners, 'claude')?.id).toBe('claude')
    expect(matchRunner(runners, 'CODEX CLI')?.id).toBe('codex')
  })
  it('falls back to a prefix', () => {
    expect(matchRunner(runners, 'cod')?.id).toBe('codex')
    expect(matchRunner(runners, 'claude (')?.id).toBe('claude-2')
  })
  it('returns null on no match or an empty query', () => {
    expect(matchRunner(runners, 'gemini')).toBeNull()
    expect(matchRunner(runners, ' ')).toBeNull()
  })
})

describe('winAction', () => {
  it('maps arguments to window actions', () => {
    expect(winAction('')).toBe('toggle')
    expect(winAction('tile')).toBe('grid')
    expect(winAction('Vertical')).toBe('columns')
    expect(winAction('col')).toBe('columns')
    expect(winAction('reset')).toBe('off')
    expect(winAction('close')).toBe('close')
    expect(winAction('diagonal')).toBeNull()
  })
})
