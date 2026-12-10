import { describe, expect, it } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import { readZip } from '@/utils/zipRead'
import { zipStore } from '@/utils/zipStore'
import { readBundleSources } from '@/plugins-host/bundle'

const text = (b: Uint8Array) => new TextDecoder().decode(b)

// Builds a zip whose entries are deflated, the way Finder / `zip` write them.
function zipDeflated(files: { name: string; body: string }[]): Uint8Array<ArrayBuffer> {
  const stored = zipStore(files)
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const v0 = new DataView(stored.buffer)
  let at = 0
  for (const f of files) {
    const name = enc.encode(f.name)
    const raw = enc.encode(f.body)
    const comp = deflateRawSync(raw)
    const crc = v0.getUint32(at + 14, true)
    at += 30 + name.length + raw.length
    const local = new Uint8Array(30 + name.length + comp.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, 8, true)
    lv.setUint32(14, crc, true); lv.setUint32(18, comp.length, true); lv.setUint32(22, raw.length, true)
    lv.setUint16(26, name.length, true); local.set(name, 30); local.set(comp, 30 + name.length)
    const c = new Uint8Array(46 + name.length)
    const cv = new DataView(c.buffer)
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(16, crc, true)
    cv.setUint32(20, comp.length, true); cv.setUint32(24, raw.length, true); cv.setUint16(28, name.length, true)
    cv.setUint32(42, offset, true); c.set(name, 46)
    parts.push(local); central.push(c); offset += local.length
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true)
  ev.setUint32(12, cdSize, true); ev.setUint32(16, offset, true)
  const out = new Uint8Array(offset + cdSize + 22)
  let p = 0
  for (const x of [...parts, ...central, end]) { out.set(x, p); p += x.length }
  return out
}

const MANIFEST = JSON.stringify({ id: 'design-request', name: 'D', version: '1', pages: [{ key: 'form', title: 'F', file: 'form.html' }] })

describe('readZip', () => {
  it('reads stored entries (our own sample zip)', async () => {
    const z = zipStore([{ name: 'design-request/manifest.json', body: MANIFEST }, { name: 'design-request/폼.html', body: '<p>안녕</p>' }])
    const entries = await readZip(new Blob([z]))
    expect(entries.map((e) => e.path)).toEqual(['design-request/manifest.json', 'design-request/폼.html'])
    expect(text(entries[1]!.bytes)).toBe('<p>안녕</p>')
  })

  it('inflates deflate entries', async () => {
    const body = '<html>' + 'x'.repeat(5000) + '</html>'
    const entries = await readZip(new Blob([zipDeflated([{ name: 'form.html', body }])]))
    expect(text(entries[0]!.bytes)).toBe(body)
  })

  it('refuses something that is not a zip', async () => {
    await expect(readZip(new Blob(['hello']))).rejects.toThrow()
  })
})

describe('readBundleSources', () => {
  const src = (path: string, body: string) => ({ path, text: async () => body })

  it('roots the bundle at manifest.json, whatever folder wraps it, and drops macOS junk', async () => {
    const b = await readBundleSources([
      src('design-request/manifest.json', MANIFEST),
      src('design-request/form.html', '<p>f</p>'),
      src('__MACOSX/design-request/._form.html', 'junk'),
      src('design-request/.DS_Store', 'junk'),
    ])
    expect(b.manifest.id).toBe('design-request')
    expect(Object.keys(b.pages)).toEqual(['form.html'])
  })

  it('works when the zip has no top folder', async () => {
    const b = await readBundleSources([src('manifest.json', MANIFEST), src('form.html', '<p>f</p>')])
    expect(Object.keys(b.pages)).toEqual(['form.html'])
  })

  it('reports a missing manifest', async () => {
    await expect(readBundleSources([src('form.html', '')])).rejects.toThrow('MANIFEST_MISSING')
  })
})
