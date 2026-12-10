import { describe, expect, it } from 'vitest'
import { crc32, zipStore } from '@/utils/zipStore'

describe('zipStore', () => {
  it('computes the standard CRC-32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })

  it('writes local headers, a central directory and an end record that point at each other', () => {
    const files = [{ name: 'd/manifest.json', body: '{"id":"x"}' }, { name: 'd/폼.html', body: '<p>hi</p>' }]
    const z = zipStore(files)
    const v = new DataView(z.buffer)
    expect(v.getUint32(0, true)).toBe(0x04034b50)
    const end = z.length - 22
    expect(v.getUint32(end, true)).toBe(0x06054b50)
    expect(v.getUint16(end + 10, true)).toBe(2)
    const cdOffset = v.getUint32(end + 16, true)
    expect(v.getUint32(cdOffset, true)).toBe(0x02014b50)
    // second central entry's local-header offset lands on a local header with the right name
    const firstNameLen = v.getUint16(cdOffset + 28, true)
    const second = cdOffset + 46 + firstNameLen
    const localAt = v.getUint32(second + 42, true)
    expect(v.getUint32(localAt, true)).toBe(0x04034b50)
    const nameLen = v.getUint16(localAt + 26, true)
    expect(new TextDecoder().decode(z.slice(localAt + 30, localAt + 30 + nameLen))).toBe('d/폼.html')
  })
})
