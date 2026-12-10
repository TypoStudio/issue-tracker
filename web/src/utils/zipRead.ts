// Minimal ZIP reader for plugin bundles: stored (0) and deflate (8) entries, inflated with the
// browser's DecompressionStream. No ZIP64, no encryption — a plugin bundle is a few small text files,
// and anything else is refused rather than half-read. Format: PKWARE APPNOTE 6.3.

export interface ZipEntry {
  /** Path inside the archive, "/"-separated, never starting with "/". */
  path: string
  bytes: Uint8Array<ArrayBuffer>
}

// A bundle is at most 20 pages of 2MB plus a manifest; this leaves room and still stops a zip bomb.
const MAX_ENTRIES = 200
const MAX_TOTAL_BYTES = 64 * 1024 * 1024

export class ZipError extends Error {}

export interface ZipLimits {
  maxEntries?: number
  maxTotalBytes?: number
  /** Refuses an entry declaring more than this many output bytes per compressed byte. */
  maxRatio?: number
}

// Inflates into a buffer of the declared size and stops the moment the data runs past it, so a
// forged size in the header cannot produce more output than the limits already allowed for.
async function inflateRaw(data: Uint8Array<ArrayBuffer>, expected: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
  const out = new Uint8Array(expected)
  let at = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (at + value.length > expected) {
      await reader.cancel().catch(() => {})
      throw new ZipError('size mismatch')
    }
    out.set(value, at)
    at += value.length
  }
  if (at !== expected) throw new ZipError('size mismatch')
  return out
}

export async function readZip(blob: Blob, limits: ZipLimits = {}): Promise<ZipEntry[]> {
  const maxEntries = limits.maxEntries ?? MAX_ENTRIES
  const maxTotalBytes = limits.maxTotalBytes ?? MAX_TOTAL_BYTES
  const buf = new Uint8Array(await blob.arrayBuffer())
  const v = new DataView(buf.buffer)
  // End of central directory: last 22 bytes plus up to 64KB of comment.
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new ZipError('not a zip file')
  const count = v.getUint16(eocd + 10, true)
  let at = v.getUint32(eocd + 16, true)
  if (count === 0xffff || at === 0xffffffff) throw new ZipError('ZIP64 is not supported')
  if (count > maxEntries) throw new ZipError('too many files')

  const dec = new TextDecoder()
  const out: ZipEntry[] = []
  let total = 0
  for (let n = 0; n < count; n++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new ZipError('broken central directory')
    const flags = v.getUint16(at + 8, true)
    const method = v.getUint16(at + 10, true)
    const compSize = v.getUint32(at + 20, true)
    const size = v.getUint32(at + 24, true)
    const nameLen = v.getUint16(at + 28, true)
    const extraLen = v.getUint16(at + 30, true)
    const commentLen = v.getUint16(at + 32, true)
    const local = v.getUint32(at + 42, true)
    // Names are read as UTF-8 whether or not bit 11 is set: macOS and most tools write UTF-8 anyway.
    const path = dec.decode(buf.subarray(at + 46, at + 46 + nameLen)).replace(/\\/g, '/').replace(/^\/+/, '')
    at += 46 + nameLen + extraLen + commentLen
    if (path.endsWith('/')) continue // directory entry
    if (flags & 1) throw new ZipError('encrypted zip files are not supported')
    // A stored entry is its own compressed form, and the slice below is sized by compSize, so the two
    // disagreeing would let a small declared size pull an arbitrary range of the file into memory.
    if (method === 0 && compSize !== size) throw new ZipError('size mismatch')
    total += size
    if (total > maxTotalBytes) throw new ZipError('archive too large')
    if (limits.maxRatio && method === 8 && size > compSize * limits.maxRatio) throw new ZipError('suspicious compression ratio')

    if (v.getUint32(local, true) !== 0x04034b50) throw new ZipError('broken local header')
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true)
    const data = buf.slice(start, start + compSize)
    let bytes: Uint8Array<ArrayBuffer>
    if (method === 0) bytes = data
    else if (method === 8) bytes = await inflateRaw(data, size)
    else throw new ZipError(`compression method ${method} is not supported`)
    out.push({ path, bytes })
  }
  return out
}

export interface ZipSlice {
  path: string
  /** The entry's bytes, still in the file: nothing is read until the caller reads this. */
  blob: Blob
}

/**
 * Lists a zip's entries without reading them, for an archive of large stored entries (an org file
 * is one per project). Only the directory at the end of the file is read. Stored entries only, and
 * no two may overlap, so one byte of the file can never be read as two different entries.
 */
export async function listStoredZip(blob: Blob, limits: { maxEntries: number; maxEntryBytes: number }): Promise<ZipSlice[]> {
  if (blob.size > 0xffffffff) throw new ZipError('archive too large')
  const tailStart = Math.max(0, blob.size - 22 - 0xffff)
  const tail = new Uint8Array(await blob.slice(tailStart).arrayBuffer())
  const tv = new DataView(tail.buffer)
  let eocd = -1
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new ZipError('not a zip file')
  const count = tv.getUint16(eocd + 10, true)
  const cdSize = tv.getUint32(eocd + 12, true)
  const cdStart = tv.getUint32(eocd + 16, true)
  if (count === 0xffff || cdStart === 0xffffffff) throw new ZipError('ZIP64 is not supported')
  if (count > limits.maxEntries) throw new ZipError('too many files')
  if (cdStart + cdSize > tailStart + eocd) throw new ZipError('broken central directory')
  const cd = new Uint8Array(await blob.slice(cdStart, cdStart + cdSize).arrayBuffer())
  const v = new DataView(cd.buffer)
  const dec = new TextDecoder()
  const out: (ZipSlice & { start: number; end: number })[] = []
  let at = 0
  for (let n = 0; n < count; n++) {
    if (at + 46 > cd.length || v.getUint32(at, true) !== 0x02014b50) throw new ZipError('broken central directory')
    const flags = v.getUint16(at + 8, true)
    const method = v.getUint16(at + 10, true)
    const compSize = v.getUint32(at + 20, true)
    const size = v.getUint32(at + 24, true)
    const nameLen = v.getUint16(at + 28, true)
    const extraLen = v.getUint16(at + 30, true)
    const commentLen = v.getUint16(at + 32, true)
    const local = v.getUint32(at + 42, true)
    if (at + 46 + nameLen > cd.length) throw new ZipError('broken central directory')
    const path = dec.decode(cd.subarray(at + 46, at + 46 + nameLen)).replace(/\\/g, '/').replace(/^\/+/, '')
    at += 46 + nameLen + extraLen + commentLen
    if (path.endsWith('/')) continue
    if (flags & 1) throw new ZipError('encrypted zip files are not supported')
    if (method !== 0) throw new ZipError(`compression method ${method} is not supported`)
    if (compSize !== size) throw new ZipError('size mismatch')
    if (size > limits.maxEntryBytes) throw new ZipError('archive too large')
    const header = new Uint8Array(await blob.slice(local, local + 30).arrayBuffer())
    if (header.length < 30) throw new ZipError('broken local header')
    const hv = new DataView(header.buffer)
    if (hv.getUint32(0, true) !== 0x04034b50) throw new ZipError('broken local header')
    const start = local + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
    if (start + size > cdStart) throw new ZipError('broken local header')
    out.push({ path, blob: blob.slice(start, start + size), start: local, end: start + size })
  }
  const sorted = [...out].sort((a, b) => a.start - b.start)
  for (let i = 1; i < sorted.length; i++) if (sorted[i]!.start < sorted[i - 1]!.end) throw new ZipError('overlapping entries')
  return out.map(({ path, blob }) => ({ path, blob }))
}
