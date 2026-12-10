// Preview mode for plugin drafts (IST-60): reads reach the server, writes never do.
//
// A draft is unreviewed code an agent just wrote, so the admin previewing it must not create real
// issues or overwrite real data by clicking around. Every write is answered here with a plausible
// echo and reported through `onWrite`, so the page keeps working and the admin sees what it tried.
import type { BridgeHttp } from './bridge'

// Per-issue plugin data lives under /plugins/<id>/issue-data. A draft is not installed, so the server
// answers 404 there; in preview it is kept in memory instead, so a read after a write sees what was
// written.
const PLUGIN_DATA_RE = /^\/plugins\/[^/]+\/issue-data\//

function notFound(): Error {
  return Object.assign(new Error('Not found'), { statusCode: 404 })
}

export function createPreviewHttp(real: Pick<BridgeHttp, 'get'>, onWrite: (method: string, path: string) => void): BridgeHttp {
  let seq = 0
  const local = new Map<string, { value: unknown; updatedAt: string }>()
  // Issues "created" in preview, so it.ui.openIssue on one of them finds it instead of a 404.
  const created = new Map<string, any>()
  const localGet = (bare: string) => {
    const hit = local.get(bare)
    return Promise.resolve({ data: hit ? hit.value : null })
  }
  const write = (method: string, path: string, body?: any) => {
    const bare = path.replace(/\?.*$/, '')
    onWrite(method, bare)
    if (PLUGIN_DATA_RE.test(bare)) {
      if (method === 'DELETE') local.delete(bare)
      else local.set(bare, { value: body?.data ?? null, updatedAt: new Date().toISOString() })
    }
    const echo = body && typeof body === 'object' && !Array.isArray(body) ? { ...body } : {}
    if (method === 'POST' && bare === '/manage/issues') {
      seq += 1
      const issue = { ...echo, id: `preview-${seq}`, code: `PREVIEW-${seq}` }
      created.set(issue.code, issue)
      return Promise.resolve(issue)
    }
    return Promise.resolve(echo)
  }
  return {
    get: (path) => {
      const bare = path.replace(/\?.*$/, '')
      const fake = /^\/issues\/(PREVIEW-\d+)$/.exec(bare)
      if (fake) return created.has(fake[1]!) ? Promise.resolve(created.get(fake[1]!)) : Promise.reject(notFound())
      return PLUGIN_DATA_RE.test(bare) ? localGet(bare) : real.get(path)
    },
    post: (path, body) => write('POST', path, body),
    put: (path, body) => write('PUT', path, body),
    patch: (path, body) => write('PATCH', path, body),
    del: (path) => write('DELETE', path),
  }
}
