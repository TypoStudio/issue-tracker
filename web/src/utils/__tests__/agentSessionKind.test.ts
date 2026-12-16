import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PLUGIN_SESSION_CODE } from '@/plugins-host/agentBrief'
import { isIssuelessWork, isPaletteSession, PALETTE_CODE } from '../agentSessionKind'

describe('isPaletteSession', () => {
  it('repeats the palette code the ask store defines', () => {
    const source = readFileSync(fileURLToPath(new URL('../../stores/agentAskStore.ts', import.meta.url)), 'utf8')
    expect(/export const PALETTE_SESSION_CODE = '([^']+)'/.exec(source)?.[1]).toBe(PALETTE_CODE)
  })

  it('is the palette conversation on the local road and the plugin builder', () => {
    expect(isPaletteSession({ issueCode: PALETTE_CODE })).toBe(true)
    expect(isPaletteSession({ issueCode: PLUGIN_SESSION_CODE })).toBe(true)
  })

  it('is a relayed conversation started as quick', () => {
    expect(isPaletteSession({ issueCode: '', contextKind: 'quick' })).toBe(true)
  })

  it('is not a conversation about an issue', () => {
    expect(isPaletteSession({ issueCode: 'IST-12', contextKind: 'issue' })).toBe(false)
    expect(isPaletteSession({ issueCode: 'IST-12' })).toBe(false)
  })

  it('is not a job with no issue (an operations check), which has no context at all', () => {
    expect(isPaletteSession({ issueCode: '' })).toBe(false)
    expect(isPaletteSession({ issueCode: '  ', contextKind: undefined })).toBe(false)
    expect(isPaletteSession({ issueCode: '', contextKind: 'trigger' })).toBe(false)
  })
})

describe('isIssuelessWork', () => {
  it('is only the conversation with no issue that the palette does not own', () => {
    expect(isIssuelessWork({ issueCode: '' })).toBe(true)
    expect(isIssuelessWork({ issueCode: '', contextKind: 'quick' })).toBe(false)
    expect(isIssuelessWork({ issueCode: PALETTE_CODE })).toBe(false)
    expect(isIssuelessWork({ issueCode: PLUGIN_SESSION_CODE })).toBe(false)
    expect(isIssuelessWork({ issueCode: 'IST-12' })).toBe(false)
  })
})
