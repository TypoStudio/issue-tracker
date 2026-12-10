import { describe, it, expect, vi, afterEach } from 'vitest'
import { useBusy } from '../useBusy'

afterEach(() => { vi.useRealTimers() })

describe('useBusy', () => {
  it('marks the key busy while running and ignores a second run with the same key', async () => {
    const busy = useBusy()
    let calls = 0
    let release!: () => void
    const fn = () => { calls++; return new Promise<boolean>((r) => { release = () => r(true) }) }

    const first = busy.run('assign', fn)
    expect(busy.state('assign')).toBe('busy')
    expect(await busy.run('assign', fn)).toBeUndefined()
    expect(calls).toBe(1)

    release()
    expect(await first).toBe(true)
    expect(busy.is('assign')).toBe(false)
  })

  it('shows done for 3 seconds after a truthy result, then clears', async () => {
    vi.useFakeTimers()
    const busy = useBusy()
    await busy.run('assign', async () => true)
    expect(busy.state('assign')).toBe('done')
    vi.advanceTimersByTime(2999)
    expect(busy.state('assign')).toBe('done')
    vi.advanceTimersByTime(1)
    expect(busy.state('assign')).toBeNull()
  })

  it('clears without done when the action resolves falsy (cancelled / nothing sent)', async () => {
    const busy = useBusy()
    await busy.run('assign', async () => false)
    expect(busy.state('assign')).toBeNull()
  })

  it('a new run during done starts over instead of being ignored', async () => {
    vi.useFakeTimers()
    const busy = useBusy()
    await busy.run('watch', async () => true)
    let ran = false
    await busy.run('watch', async () => { ran = true; return true })
    expect(ran).toBe(true)
    vi.advanceTimersByTime(3000)
    expect(busy.state('watch')).toBeNull()
  })

  it('clears the key and rethrows when the action fails', async () => {
    const busy = useBusy()
    await expect(busy.run('x', () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
    expect(busy.state('x')).toBeNull()
  })
})
