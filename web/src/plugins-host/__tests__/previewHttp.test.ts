import { describe, expect, it, vi } from 'vitest'
import { createPluginBridge, type BridgeDeps } from '@/plugins-host/bridge'
import { createPreviewHttp } from '@/plugins-host/previewHttp'
import type { PluginContext } from '@/api/plugins'

const context: PluginContext = {
  plugin: {
    id: 'draft-pl',
    name: 'Draft',
    version: '0.1.0',
    pages: [{ key: 'form', title: 'Form' }],
    permissions: ['issues:read', 'issues:create', 'pluginData'],
    updateFields: [],
  },
  me: { userId: 'u1', name: 'Me', email: 'me@example.com' },
  roles: { audience: true, operator: true },
  projects: [{ id: 'P1', name: 'Design', prefix: 'DES', teamId: 't1' }],
  lang: 'ko',
}

function setup() {
  const real = { get: vi.fn(async (_path: string): Promise<any> => ({ items: [], total: 0 })) }
  const writes: string[] = []
  const http = createPreviewHttp(real, (method, path) => writes.push(`${method} ${path}`))
  const deps: BridgeDeps = {
    pluginId: 'draft-pl',
    context,
    params: {},
    http,
    users: () => [],
    teams: () => [],
    openPage: vi.fn(),
    toast: vi.fn(),
  }
  return { real, writes, http, bridge: createPluginBridge(deps) }
}

describe('preview http', () => {
  it('sends reads to the server', async () => {
    const { real, bridge, writes } = setup()
    await bridge.call('issues.search', {})
    expect(real.get).toHaveBeenCalledWith('/manage/issues/search?projectId=P1')
    expect(writes).toEqual([])
  })

  it('answers issue creation locally with a preview id and reports both writes', async () => {
    const { real, bridge, writes } = setup()
    const a: any = await bridge.call('issues.create', { projectId: 'P1', title: 'One', pluginData: { x: 1 } })
    const b: any = await bridge.call('issues.create', { projectId: 'P1', title: 'Two' })
    expect(a).toMatchObject({ id: 'preview-1', code: 'PREVIEW-1', title: 'One', projectId: 'P1', pluginData: { x: 1 } })
    expect(b).toMatchObject({ id: 'preview-2', code: 'PREVIEW-2' })
    expect(writes).toEqual([
      'POST /manage/issues',
      'PUT /plugins/draft-pl/issue-data/P1/preview-1',
      'POST /manage/issues',
    ])
    expect(real.get).not.toHaveBeenCalled()
  })

  it('echoes other writes and still keeps the bridge permission checks', async () => {
    const { bridge, writes, http } = setup()
    expect(await http.put('/x/y', { a: 1 })).toEqual({ a: 1 })
    expect(await http.del('/x?y=1')).toEqual({})
    await expect(bridge.call('comments.add', { id: 'i1', body: 'hi' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' })
    expect(writes).toEqual(['PUT /x/y', 'DELETE /x'])
  })
})

describe('preview plugin data', () => {
  it('keeps per-issue plugin data in memory and never asks the server', async () => {
    const { real, bridge } = setup()
    const created = await bridge.call('issues.create', { projectId: 'P1', title: 'T' })
    expect(await bridge.call('pluginData.get', { id: created.id })).toBeNull()
    await bridge.call('pluginData.set', { id: created.id, data: { kind: '배너' } })
    expect(await bridge.call('pluginData.get', { id: created.id })).toEqual({ kind: '배너' })
    expect(real.get.mock.calls.some(([p]) => String(p).includes('/issue-data/'))).toBe(false)
  })
})

describe('ui.openIssue', () => {
  it('opens the tracker issue view for an issue the preview just created, and refuses issues outside the target projects', async () => {
    const real = { get: vi.fn(async (_p: string): Promise<any> => ({ code: 'OTH-1', projectId: 'OTHER' })) }
    const http = createPreviewHttp(real, () => {})
    const openIssue = vi.fn()
    const bridge = createPluginBridge({
      pluginId: 'draft-pl', context, params: {}, http, users: () => [], teams: () => [],
      openPage: vi.fn(), toast: vi.fn(), openIssue,
    })
    const created = await bridge.call('issues.create', { projectId: 'P1', title: 'T' })
    await bridge.call('ui.openIssue', { code: created.code })
    expect(openIssue).toHaveBeenCalledWith(created.code, expect.objectContaining({ code: created.code }))
    await expect(bridge.call('ui.openIssue', { code: 'OTH-1' })).rejects.toMatchObject({ code: 'OUT_OF_SCOPE' })
  })
})
