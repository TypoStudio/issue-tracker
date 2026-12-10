import { describe, expect, it } from 'vitest'
import { csvSafeText, escapeCell } from '@/utils/csv'

describe('csv cells', () => {
  it.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\tx', '\rx'])('keeps %j from running as a formula', (v) => {
    expect(csvSafeText(v)).toBe(`'${v}`)
  })

  it('leaves ordinary text and real numbers alone', () => {
    expect(csvSafeText('제목 = 값')).toBe('제목 = 값')
    expect(csvSafeText(-5)).toBe('-5')
    expect(csvSafeText(null)).toBe('')
  })

  it('still quotes what needs quoting, after the prefix', () => {
    expect(escapeCell('=a,b')).toBe(`"'=a,b"`)
    expect(escapeCell('say "hi"')).toBe(`"say ""hi"""`)
  })
})
