import { describe, expect, test } from 'vitest'
import en from './locales/en.json'
import ja from './locales/ja.json'

type Tree = { [k: string]: unknown }
function flat(o: Tree, p = '', out: Record<string, unknown> = {}) {
  for (const [k, v] of Object.entries(o)) {
    const key = p ? `${p}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) flat(v as Tree, key, out)
    else out[key] = v
  }
  return out
}
const placeholders = (v: unknown) => (JSON.stringify(v).match(/\{[^{}]*\}|@:[\w.]+/g) ?? []).sort()

describe('Japanese catalogue', () => {
  const fe = flat(en as Tree)
  const fj = flat(ja as Tree)
  test('has every English key and no others', () => {
    expect(Object.keys(fj).sort()).toEqual(Object.keys(fe).sort())
  })
  test('keeps placeholders, plural segments and list lengths; nothing empty or left in Korean', () => {
    for (const [k, v] of Object.entries(fe)) {
      const j = fj[k]
      expect(placeholders(j), k).toEqual(placeholders(v))
      if (Array.isArray(v)) expect((j as unknown[]).length, k).toBe(v.length)
      if (typeof v === 'string') {
        expect(String(j).split('|').length, k).toBe(v.split('|').length)
        if (v.trim()) expect(String(j).trim(), k).not.toBe('')
      }
      if (!k.endsWith('.ko')) expect(JSON.stringify(j), k).not.toMatch(/[\uac00-\ud7a3]/)
    }
  })
})
