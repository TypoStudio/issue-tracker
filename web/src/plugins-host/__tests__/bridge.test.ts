import { describe, expect, it, vi } from 'vitest'
import { createPluginBridge, isPluginRequest, toBridgeError, type BridgeDeps } from '@/plugins-host/bridge'
import { buildPluginSrcdoc, PLUGIN_CSP, PLUGIN_SDK_SOURCE } from '@/plugins-host/sdk'
import type { PluginContext } from '@/api/plugins'

const ctx = (over: Partial<PluginContext> = {}): PluginContext => ({
  plugin: {
    id: 'pl',
    name: 'Plugin',
    version: '1.0.0',
    pages: [{ key: 'form', title: 'Form', menu: true }, { key: 'cal', title: 'Cal' }],
    permissions: ['issues:read', 'issues:create', 'issues:assign', 'pluginData'],
    updateFields: ['title', 'startDate', 'assigneeId'],
  },
  me: { userId: 'u1', name: 'Me', email: 'me@example.com' },
  roles: { audience: true, operator: false },
  projects: [{ id: 'P1', name: 'Design', prefix: 'DES', teamId: 't1' }],
  lang: 'ko',
  ...over,
})

function setup(context = ctx()) {
  const http = {
    get: vi.fn(async (path: string): Promise<any> => {
      if (path.startsWith('/issues/')) {
        const code = decodeURIComponent(path.slice('/issues/'.length))
        return { id: `id-${code}`, code, projectId: code.startsWith('DES') ? 'P1' : 'P9', pluginData: { pl: { a: 1 }, other: { secret: true } } }
      }
      if (path.startsWith('/manage/issues/search')) return { items: [{ id: 'i1', projectId: 'P1', pluginData: { other: 1 } }], total: 1 }
      return null
    }),
    post: vi.fn(async (_path: string, body: any): Promise<any> => ({ id: 'new1', ...body })),
    patch: vi.fn(async (_path: string, body: any): Promise<any> => ({ id: 'i1', projectId: 'P1', ...body })),
    put: vi.fn(async (_path: string, body: any): Promise<any> => body),
    del: vi.fn(async (): Promise<any> => ({})),
  }
  const deps: BridgeDeps = {
    pluginId: 'pl',
    context,
    params: { readonly: true },
    http,
    users: () => [],
    teams: () => [],
    openPage: vi.fn(),
    toast: vi.fn(),
    openCalendar: vi.fn(),
  }
  return { bridge: createPluginBridge(deps), http, deps }
}

describe('plugin bridge', () => {
  it('exposes only this plugin\'s pluginData and remembers the issue project', async () => {
    const { bridge, http } = setup()
    const issue: any = await bridge.call('issues.get', { code: 'DES-1' })
    expect(issue.pluginData).toEqual({ a: 1 })
    await bridge.call('pluginData.get', { id: 'id-DES-1' })
    expect(http.get).toHaveBeenLastCalledWith('/plugins/pl/issue-data/P1/id-DES-1')
  })

  it('rejects issues outside the target projects', async () => {
    const { bridge } = setup()
    await expect(bridge.call('issues.get', { code: 'OTH-1' })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' })
    await expect(bridge.call('issues.search', { projectId: 'P9' })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' })
    await expect(bridge.call('issues.create', { projectId: 'P9', title: 'x' })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' })
  })

  it('scopes search to the target projects by default', async () => {
    const { bridge, http } = setup()
    const res: any = await bridge.call('issues.search', { keyword: 'logo' })
    expect(http.get.mock.calls[0]![0]).toContain('projectId=P1')
    expect(res.items[0].pluginData).toBeNull()
  })

  it('strips assignees on create', async () => {
    const { bridge, http } = setup()
    await bridge.call('issues.create', { projectId: 'P1', title: 'Req', assigneeId: 'u2', assigneeIds: ['u2'] })
    const body = http.post.mock.calls[0]![1]
    expect(body).toEqual({ projectId: 'P1', title: 'Req' })
  })

  it('limits update to updateFields and never assignees', async () => {
    const { bridge } = setup()
    await bridge.call('issues.get', { code: 'DES-2' })
    await expect(bridge.call('issues.update', { id: 'id-DES-2', patch: { status: 'done' } })).rejects.toMatchObject({ code: 'FIELD_NOT_ALLOWED' })
    await expect(bridge.call('issues.update', { id: 'id-DES-2', patch: { assigneeId: 'u2' } })).rejects.toMatchObject({ code: 'FIELD_NOT_ALLOWED' })
    await expect(bridge.call('issues.update', { id: 'id-DES-2', patch: { title: 'ok' } })).resolves.toBeTruthy()
  })

  it('requires the operator role to assign, and a known issue id', async () => {
    const { bridge } = setup()
    await expect(bridge.call('issues.assign', { id: 'x', input: { assigneeIds: ['u2'] } })).rejects.toMatchObject({ code: 'NOT_OPERATOR' })
    const op = setup(ctx({ roles: { audience: true, operator: true } }))
    await expect(op.bridge.call('issues.assign', { id: 'never-seen', input: { assigneeIds: ['u2'] } })).rejects.toMatchObject({ code: 'UNKNOWN_ISSUE' })
    await op.bridge.call('issues.assign', { id: { projectId: 'P1', id: 'i1' }, input: { assigneeIds: ['u2'], startDate: '2026-11-03' } })
    expect(op.http.patch).toHaveBeenCalledWith('/manage/issues/P1/i1', { assigneeIds: ['u2'], assigneeId: 'u2', startDate: '2026-11-03' })
  })

  it('enforces manifest permissions', async () => {
    const { bridge } = setup(ctx({ plugin: { ...ctx().plugin, permissions: [] } }))
    await expect(bridge.call('issues.search', {})).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    await expect(bridge.call('me', null)).resolves.toMatchObject({ userId: 'u1' })
    await expect(bridge.call('nope', null)).rejects.toMatchObject({ code: 'UNKNOWN_METHOD' })
  })

  it('passes openPage params and exposes them through context', async () => {
    const { bridge, deps } = setup()
    expect(await bridge.call('context', null)).toMatchObject({ params: { readonly: true } })
    await bridge.call('ui.openPage', { pageKey: 'cal', params: { x: 1 } })
    expect(deps.openPage).toHaveBeenCalledWith('cal', { x: 1 })
    await expect(bridge.call('ui.openPage', { pageKey: 'zzz' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('opens the tracker calendar for a target project', async () => {
    const { bridge, deps } = setup()
    await bridge.call('ui.openCalendar', {})
    expect(deps.openCalendar).toHaveBeenCalledWith()
  })

  it('maps errors and validates requests', () => {
    expect(toBridgeError(Object.assign(new Error('nope'), { statusCode: 404 }))).toEqual({ code: 'HTTP_404', message: 'nope' })
    expect(isPluginRequest({ it: 'plugin/1', id: 'm1', method: 'me' })).toBe(true)
    expect(isPluginRequest({ it: 1, id: 'm1', method: 'me' })).toBe(false)
  })
})

describe('buildPluginSrcdoc', () => {
  const head = `<!doctype html><meta http-equiv="Content-Security-Policy"`
  it('puts the CSP and SDK first, before anything the page wrote', () => {
    const out = buildPluginSrcdoc('<!doctype html><html><head><title>x</title></head><body></body></html>')
    expect(out.startsWith(head)).toBe(true)
    expect(out).toContain(PLUGIN_CSP)
    expect(out).toContain('window.parent.postMessage')
    expect(out.match(/<!doctype/gi)?.length).toBe(1)
  })

  it('cannot be displaced by a commented-out <head> or an early script', () => {
    for (const page of ['<!-- <head> --><html><head></head></html>', "<script>new WebSocket('wss://x')</script><head></head>", '<div>hi</div>']) {
      const out = buildPluginSrcdoc(page)
      expect(out.startsWith(head)).toBe(true)
      expect(out.indexOf('Content-Security-Policy')).toBeLessThan(out.indexOf(page.slice(0, 8)))
    }
  })
})

describe('SDK source', () => {
  it('defines window.it and posts tagged requests to the parent', async () => {
    const sent: any[] = []
    const listeners: ((e: any) => void)[] = []
    const parent = { postMessage: (msg: any) => sent.push(msg) }
    const win: any = { parent, addEventListener: (_: string, fn: any) => listeners.push(fn) }
    expect(PLUGIN_SDK_SOURCE).not.toMatch(/<\/script/i)
    new Function('window', PLUGIN_SDK_SOURCE)(win)
    const p = win.it.issues.update('i1', { title: 'x' })
    expect(sent[0]).toEqual({ it: 'plugin/1', id: 'm1', method: 'issues.update', params: { id: 'i1', patch: { title: 'x' } } })
    listeners[0]!({ source: parent, data: { it: 'plugin/1', id: 'm1', result: { ok: true } } })
    await expect(p).resolves.toEqual({ ok: true })
    const q = win.it.issues.get('X-1')
    listeners[0]!({ source: parent, data: { it: 'plugin/1', id: 'm2', error: { code: 'PERMISSION_DENIED', message: 'no' } } })
    await expect(q).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
  })

  describe('daily workload check (IST-65)', () => {
    const withCheck = (check: BridgeDeps['checkWorkload'], context = ctx()) => {
      const t = setup(context)
      t.http.get.mockImplementation(async (path: string): Promise<any> => (path.startsWith('/manage/issues/P1/')
        ? { id: 'i1', code: 'DES-1', title: 'T', projectId: 'P1', priority: 'medium', assigneeIds: ['u1'], startDate: '2026-11-09', endDate: '2026-11-09' }
        : null))
      const bridge = createPluginBridge({ ...t.deps, checkWorkload: check })
      return { ...t, bridge }
    }

    it('saves the issue with the dates the check moved it to, then pushes the others naming it', async () => {
      const apply = vi.fn(async () => {})
      const check = vi.fn(async () => ({ dates: { startDate: '2026-11-10', endDate: '2026-11-10' }, apply }))
      const { bridge, http } = withCheck(check)
      await bridge.call('issues.update', { id: { projectId: 'P1', id: 'i1' }, patch: { startDate: '2026-11-09' } })
      expect(check).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1', projectId: 'P1', priority: 'medium', startDate: '2026-11-09' }), undefined)
      expect(http.patch).toHaveBeenCalledWith('/manage/issues/P1/i1', { startDate: '2026-11-10', endDate: '2026-11-10' })
      expect(apply).toHaveBeenCalledWith({ issueId: 'i1', code: 'DES-1', title: 'T' })
    })

    it('a cancel at the check reaches the plugin as CANCELLED and nothing is saved', async () => {
      const { bridge, http } = withCheck(vi.fn(async () => false as const))
      await expect(bridge.call('issues.update', { id: { projectId: 'P1', id: 'i1' }, patch: { startDate: '2026-11-09' } })).rejects.toMatchObject({ code: 'CANCELLED' })
      expect(http.patch).not.toHaveBeenCalled()
    })

    it('changes that cannot overfill a day skip the check', async () => {
      const check = vi.fn()
      const { bridge, http } = withCheck(check)
      await bridge.call('issues.update', { id: { projectId: 'P1', id: 'i1' }, patch: { title: 'x' } })
      expect(check).not.toHaveBeenCalled()
      expect(http.patch).toHaveBeenCalledWith('/manage/issues/P1/i1', { title: 'x' })
    })

    it('assign checks only the newly added assignees', async () => {
      const check = vi.fn(async () => null)
      const { bridge } = withCheck(check, ctx({ roles: { audience: true, operator: true } }))
      await bridge.call('issues.assign', { id: { projectId: 'P1', id: 'i1' }, input: { assigneeIds: ['u1', 'u2'] } })
      expect(check).toHaveBeenCalledWith(expect.objectContaining({ assigneeIds: ['u1', 'u2'] }), ['u2'])
      check.mockClear()
      await bridge.call('issues.assign', { id: { projectId: 'P1', id: 'i1' }, input: { assigneeIds: ['u1'] } })
      expect(check).not.toHaveBeenCalled()
    })
  })
})
