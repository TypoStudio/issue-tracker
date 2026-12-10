import { describe, expect, it } from 'vitest'
import { deflateRawSync } from 'node:zlib'
import { readZip } from '@/utils/zipRead'
import { zipStore } from '@/utils/zipStore'
import { buildItkArchive, ITK_MAX_FILE_BYTES, itkFileName, ItkError, readItkArchive, type ItkPayload } from '@/utils/itkArchive'

const FILE = { id: 'f1', path: 'files/f1/a.txt', name: 'a.txt', size: 5, contentType: 'text/plain', role: 'attachment' as const }

function payload(files = [FILE]): ItkPayload {
  return {
    manifest: { format: 'itk', formatVersion: 1, kind: 'issue', files },
    issues: [{ ref: 'i1', title: 'T' }],
    people: [{ ref: 'p1', name: 'A' }],
  }
}

function base(extra: { name: string; body: string | Uint8Array }[] = [], p: ItkPayload = payload()): Blob {
  return new Blob([zipStore([
    { name: 'manifest.json', body: JSON.stringify(p.manifest) },
    { name: 'data/issues.json', body: JSON.stringify(p.issues) },
    { name: 'data/people.json', body: JSON.stringify(p.people) },
    { name: 'files/f1/a.txt', body: 'hello' },
    ...extra,
  ])])
}

// A single deflated entry whose header claims `declared` bytes while the data expands to `actual`.
function bomb(actual: number, declared: number): Blob {
  const name = new TextEncoder().encode('data/issues.json')
  const comp = deflateRawSync(Buffer.alloc(actual))
  const local = new Uint8Array(30 + name.length + comp.length)
  const lv = new DataView(local.buffer)
  lv.setUint32(0, 0x04034b50, true); lv.setUint16(8, 8, true)
  lv.setUint32(18, comp.length, true); lv.setUint32(22, declared, true); lv.setUint16(26, name.length, true)
  local.set(name, 30); local.set(comp, 30 + name.length)
  const central = new Uint8Array(46 + name.length)
  const cv = new DataView(central.buffer)
  cv.setUint32(0, 0x02014b50, true); cv.setUint16(10, 8, true); cv.setUint32(20, comp.length, true)
  cv.setUint32(24, declared, true); cv.setUint16(28, name.length, true); central.set(name, 46)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, 1, true); ev.setUint16(10, 1, true)
  ev.setUint32(12, central.length, true); ev.setUint32(16, local.length, true)
  return new Blob([local, central, end])
}

async function failure(p: Promise<unknown>): Promise<ItkError> {
  try {
    await p
  } catch (e) {
    expect(e).toBeInstanceOf(ItkError)
    return e as ItkError
  }
  throw new Error('expected a rejection')
}

describe('itk archive', () => {
  it('round-trips the payload and the file bytes', async () => {
    const bytes = new TextEncoder().encode('hello')
    const archive = await readItkArchive(new Blob([buildItkArchive(payload(), new Map([['f1', bytes]]))]))
    expect(archive.payload.issues[0].title).toBe('T')
    expect(new TextDecoder().decode(archive.files.get('f1')!)).toBe('hello')
  })

  it('refuses a missing file body when packing', () => {
    expect(() => buildItkArchive(payload(), new Map())).toThrow(ItkError)
  })

  it.each([
    '../evil.txt',
    'files/../../etc/passwd',
    'files/f1/../../x.txt',
    'data/../../x.json',
    'files/f1/./a.txt',
  ])('refuses the traversing path %s', async (name) => {
    expect((await failure(readItkArchive(base([{ name, body: 'x' }])))).code).toBe('bad_path')
  })

  it('folds backslash traversal into the same refusal', async () => {
    expect((await failure(readItkArchive(base([{ name: '..\\..\\evil.txt', body: 'x' }])))).code).toBe('bad_path')
  })

  it.each(['evil.txt', 'data/other.json', 'files/f1/sub/x.txt', 'files/no_name'])('refuses the unexpected entry %s', async (name) => {
    expect((await failure(readItkArchive(base([{ name, body: 'x' }])))).code).toBe('bad_layout')
  })

  it('refuses an undeclared bundled file', async () => {
    expect((await failure(readItkArchive(base([{ name: 'files/extra/x.bin', body: 'x' }])))).code).toBe('file_mismatch')
  })

  it('refuses a declared file that is missing or the wrong size', async () => {
    const gone = payload([{ ...FILE, id: 'f2', path: 'files/f2/b.txt' }])
    expect((await failure(readItkArchive(base([], gone)))).code).toBe('file_mismatch')
    expect((await failure(readItkArchive(base([], payload([{ ...FILE, size: 99 }]))))).code).toBe('file_mismatch')
  })

  it('refuses a file over the size limit before reading it', async () => {
    const blob = { size: ITK_MAX_FILE_BYTES + 1 } as Blob
    expect((await failure(readItkArchive(blob))).code).toBe('too_large')
  })

  it('stops a forged-size bomb as soon as the output passes the declared size', async () => {
    expect((await failure(readItkArchive(bomb(64 * 1024 * 1024, 16)))).code).toBe('too_large')
  })

  it('refuses a compression ratio no real file has', async () => {
    expect((await failure(readItkArchive(bomb(64 * 1024 * 1024, 64 * 1024 * 1024)))).code).toBe('too_large')
  })

  it('refuses too many entries', async () => {
    const many = Array.from({ length: 1200 }, (_, i) => ({ name: `files/f1/n${i}.txt`, body: '' }))
    expect((await failure(readItkArchive(base(many)))).code).toBe('too_large')
  })

  it('refuses things that are not .itk files', async () => {
    expect((await failure(readItkArchive(new Blob(['not a zip'])))).code).toBe('not_itk')
    const noManifest = new Blob([zipStore([{ name: 'data/issues.json', body: '[]' }])])
    expect((await failure(readItkArchive(noManifest))).code).toBe('not_itk')
    const badJson = new Blob([zipStore([{ name: 'manifest.json', body: '{' }])])
    expect((await failure(readItkArchive(badJson))).code).toBe('not_itk')
  })

  it('refuses a newer format version with its own error', async () => {
    const p = payload()
    p.manifest.formatVersion = 2
    expect((await failure(readItkArchive(base([], p)))).code).toBe('version')
  })

  it('refuses a duplicate path', async () => {
    expect((await failure(readItkArchive(base([{ name: 'files/f1/a.txt', body: 'x' }])))).code).toBe('bad_layout')
  })

  it('names files after org, code and date, with unsafe characters removed', () => {
    const date = new Date(2026, 10, 9)
    expect(itkFileName('acme', 'IST-12', date)).toBe('itk-acme-IST-12-2026-11-09.itk')
    expect(itkFileName('../a b', 'IST-1', date)).toBe('itk-a-b-IST-1-2026-11-09.itk')
    expect(itkFileName('', '', date)).toBe('itk-org-issue-2026-11-09.itk')
  })
})

describe('readZip limits', () => {
  it('keeps its default behaviour for callers that pass no limits', async () => {
    const entries = await readZip(new Blob([zipStore([{ name: 'a.txt', body: 'x' }])]))
    expect(entries).toHaveLength(1)
  })
})

describe('zipStore', () => {
  it('stores binary bodies unchanged', async () => {
    const bytes = new Uint8Array([0, 1, 2, 255])
    const [entry] = await readZip(new Blob([zipStore([{ name: 'b.bin', body: bytes }])]))
    expect([...entry!.bytes]).toEqual([0, 1, 2, 255])
  })
})
