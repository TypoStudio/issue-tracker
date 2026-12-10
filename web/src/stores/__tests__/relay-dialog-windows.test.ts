// @vitest-environment happy-dom
//
// IST-57 — one conversation window per job/session, and the grid arrangement.
//
// Filed under `relay-*` because that is the glob `vitest.config.ts` runs.

import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/api/client', () => ({
  get: vi.fn(async () => ({})),
  post: vi.fn(async () => ({})),
  patch: vi.fn(async () => ({})),
  del: vi.fn(async () => ({})),
  getActiveOrgId: () => 'org_1',
  pendingRequests: { value: 0 },
}))
vi.mock('@/router', () => ({ default: { push: vi.fn(async () => {}) } }))

import { useAgentSessionStore } from '@/stores/agentSessionStore'
import { useAgentJobsStore } from '@/stores/agentJobsStore'
import { useIssueViewStore } from '@/stores/issueViewStore'
import {
  closeAllWindows,
  closeTopWindow,
  expandedKey,
  isWindowMinimized,
  restoreWindow,
  setWindowExpanded,
  multiWindow,
  registerWindow,
  tiled,
  tileMode,
  tileWindows,
  toggleTiles,
  unregisterWindow,
  windowList,
  untileWindows,
} from '@/utils/dialogWindows'

function addSession(id: string, issueCode: string) {
  useAgentSessionStore().sessions.set(id, {
    id, issueCode, runnerId: 'claude', model: '', status: 'idle',
    createdAt: 0, lastActivityAt: 0, server: window.location.origin,
  } as any)
}

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('conversation windows', () => {
  it('opens one window per session and brings an open one forward instead of adding another', () => {
    const store = useAgentSessionStore()
    const view = useIssueViewStore()
    addSession('s1', 'FON-1')
    addSession('s2', 'FON-2')

    store.open('s1')
    store.open('s2')
    expect(store.openSessions.map((w) => w.session.id)).toEqual(['s1', 's2'])

    store.open('s1')
    expect(store.openSessions).toHaveLength(2)
    expect(view.frontKey).toBe('session:s1')

    store.close('s1')
    expect(store.openSessions.map((w) => w.session.id)).toEqual(['s2'])
  })

  it('hands a window to a new session in place, keeping the window key', () => {
    const store = useAgentSessionStore()
    addSession('s1', 'FON-1')
    addSession('s3', 'FON-1')
    store.open('s1')
    const win = store.openSessions[0].win

    store.open('s3', { replace: 's1' })
    expect(store.openSessions).toEqual([{ win, session: expect.objectContaining({ id: 's3' }) }])
  })

  it('keeps one window per job, and a follow-up job takes over its window', () => {
    const jobs = useAgentJobsStore()
    for (const id of ['j1', 'j2', 'j3']) jobs.jobs.set(id, { id, issueCode: 'FON-1', status: 'running' } as any)

    jobs.openChat('j1')
    jobs.openChat('j2')
    jobs.openChat('j1')
    expect(jobs.openJobs.map((w) => w.job.id)).toEqual(['j1', 'j2'])

    jobs.openChat('j3', { replace: 'j1' })
    expect(jobs.openJobs.map((w) => w.job.id)).toEqual(['j3', 'j2'])
    expect(jobs.isChatOpen('j1')).toBe(false)
  })
})

describe('window arrangement', () => {
  afterEach(() => {
    untileWindows()
    for (const k of ['a', 'b', 'c']) unregisterWindow(k)
  })

  function box(): HTMLElement {
    const el = document.createElement('div')
    el.style.cssText = 'left: 10px; top: 20px; width: 300px; height: 200px;'
    document.body.appendChild(el)
    return el
  }

  it('expanding a tiled window drops its tile geometry and docks the rest', () => {
    const a = box(), b = box(), c = box()
    let aExpanded = false
    const raised: string[] = []
    registerWindow('a', () => a, { label: () => 'FON-1', collapse: () => { aExpanded = false; setWindowExpanded('a', false) } })
    registerWindow('b', () => b, { label: () => 'FON-2', kind: 'issue', raise: () => raised.push('b'), expand: () => setWindowExpanded('b', true) })
    registerWindow('c', () => c, { label: () => 'FON-3' })
    tileWindows()
    expect(a.style.getPropertyValue('width')).not.toBe('300px')

    aExpanded = true
    setWindowExpanded('a', true)
    expect(a.style.cssText).toContain('width: 300px')
    expect(isWindowMinimized('a')).toBe(false)
    expect(isWindowMinimized('b')).toBe(true)
    expect(windowList.value.map((w) => [w.label, w.kind, w.active])).toEqual([
      ['FON-1', 'chat', true], ['FON-2', 'issue', false], ['FON-3', 'chat', false],
    ])

    // Picking the expanded window itself leaves it expanded.
    restoreWindow('a')
    expect(expandedKey.value).toBe('a')

    // Picking another window while one is expanded expands the picked one instead.
    restoreWindow('b')
    expect(aExpanded).toBe(false)
    expect(expandedKey.value).toBe('b')
    expect(raised).toEqual(['b'])
    expect(windowList.value.find((w) => w.active)?.key).toBe('b')
  })

  it('전체 닫기 runs every window\'s own close', () => {
    const closed: string[] = []
    for (const k of ['a', 'b', 'c']) registerWindow(k, () => null, { close: () => { closed.push(k); unregisterWindow(k) } })
    closeAllWindows()
    expect(closed).toEqual(['a', 'b', 'c'])
    expect(multiWindow.value).toBe(false)
  })

  it('a backdrop click closes only the top window (IST-71)', () => {
    const closed: string[] = []
    const inOverlay = (z: number) => {
      const ov = document.createElement('div')
      ov.className = 'modal-overlay'
      ov.style.zIndex = String(z)
      const el = document.createElement('div')
      ov.appendChild(el)
      document.body.appendChild(ov)
      return el
    }
    const els = { a: inOverlay(1010), b: inOverlay(1030), c: inOverlay(1020) }
    for (const k of ['a', 'b', 'c'] as const) registerWindow(k, () => els[k], { close: () => { closed.push(k); unregisterWindow(k) } })
    closeTopWindow()
    expect(closed).toEqual(['b'])
    setWindowExpanded('a', true)
    closeTopWindow()
    expect(closed).toEqual(['b', 'a'])
    unregisterWindow('c')
    document.body.innerHTML = ''
  })

  it('tiles the open windows without overlap and puts them back on untile', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const els = [box(), box(), box()]
    const before = els.map((e) => e.style.cssText)
    els.forEach((el, i) => registerWindow(['a', 'b', 'c'][i], () => el))
    expect(multiWindow.value).toBe(true)

    tileWindows()
    expect(tiled.value).toBe(true)
    const rects = els.map((e) => ({
      l: parseInt(e.style.left), t: parseInt(e.style.top),
      w: parseInt(e.style.width), h: parseInt(e.style.height),
    }))
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j]
        const overlap = a.l < b.l + b.w && b.l < a.l + a.w && a.t < b.t + b.h && b.t < a.t + a.h
        expect(overlap).toBe(false)
      }
    }

    untileWindows()
    expect(els.map((e) => e.style.cssText)).toEqual(before)
  })

  it('lays the windows out side by side at full height in column mode', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1200, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true })
    const els = [box(), box(), box()]
    els.forEach((el, i) => registerWindow(['a', 'b', 'c'][i], () => el))

    tileWindows('columns')
    expect(tileMode.value).toBe('columns')
    const tops = new Set(els.map((e) => e.style.top))
    const heights = new Set(els.map((e) => e.style.height))
    expect(tops.size).toBe(1)
    expect(heights.size).toBe(1)
    const lefts = els.map((e) => parseInt(e.style.left))
    expect(lefts[0]).toBeLessThan(lefts[1])
    expect(lefts[1]).toBeLessThan(lefts[2])
  })

  it('switches between arrangements, and the active one again restores', () => {
    const [a, b] = [box(), box()]
    const before = a.style.cssText
    registerWindow('a', () => a)
    registerWindow('b', () => b)
    toggleTiles('grid')
    expect(tileMode.value).toBe('grid')
    toggleTiles('columns')
    expect(tileMode.value).toBe('columns')
    toggleTiles('columns')
    expect(tiled.value).toBe(false)
    expect(a.style.cssText).toBe(before)
  })

  it('gives the last window back its own place when the others close', () => {
    const [a, b] = [box(), box()]
    const before = a.style.cssText
    registerWindow('a', () => a)
    registerWindow('b', () => b)
    tileWindows()
    unregisterWindow('b')
    expect(tiled.value).toBe(false)
    expect(a.style.cssText).toBe(before)
  })
})
