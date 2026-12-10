// Doc store — org/project document spaces (Confluence-like).
// Kept separate from issueStore; docs are loaded lazily per space so orgs that
// never open the docs pay nothing.
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { get, post, patch, put, del } from '@/api/client'
import { useIssueStore } from '@/stores/issueStore'

export interface DocAttachment {
  id: string
  fileName: string
  fileSize: number
  contentType: string
  s3Key: string
  uploadedBy?: string | null
  uploadedAt?: string | null
}

export interface Doc {
  importedFrom?: { importId?: string; sourceOrg?: string } | null
  id: string
  orgId?: string
  spaceId: string
  code?: string
  title: string
  summary?: string
  bodyHtml?: string
  bodyFormat?: 'html' | 'markdown'
  parentId?: string | null
  order?: number
  visibility?: 'org' | 'team' | 'private'
  teamId?: string | null
  teamIds?: string[]
  tags?: string[]
  attachments?: DocAttachment[]
  likeCount?: number
  dislikeCount?: number
  links?: string[]
  snippet?: string
  createdBy?: string | null
  createdByName?: string | null
  createdAt?: string
  updatedBy?: string | null
  updatedByName?: string | null
  updatedAt?: string
}

export interface DocVersion {
  docId: string
  spaceId: string
  ts: string
  title: string
  bodyHtml?: string
  bodyFormat?: string
  updatedBy?: string | null
  updatedByName?: string | null
  importedMarker?: boolean
}

export interface DocBacklink {
  id: string
  spaceId: string
  title: string
  updatedAt?: string
}

export interface DocComment {
  id: string
  docId?: string
  ts: string
  authorId?: string | null
  authorName?: string | null
  body: string
  attachments?: DocAttachment[]
  /** ISO timestamp of the last edit (undefined/null = never edited) */
  updatedAt?: string | null
  importedMarker?: boolean
}

export interface DocReactions {
  like: number
  dislike: number
  mine: 'like' | 'dislike' | null
}

export const useDocStore = defineStore('docs', () => {
  // Doc metadata of the space currently open in DocsView (no bodies).
  const docs = ref<Doc[]>([])
  const currentSpaceId = ref('')
  const loading = ref(false)
  // Per-space doc counts for the sidebar project list while the docs route is active.
  const spaceCounts = ref<Record<string, number>>({})

  // Anonymous (public project) mode routes reads through /api/public/*, where only docs of public
  // projects with org visibility exist. Everything else — counts, tags, search, versions, comments,
  // reactions and every mutation — has no anonymous endpoint and answers empty instead of 401ing.
  // Returns a path builder for the public docs endpoints, or null outside public mode.
  function publicDocsBase(): ((sub?: string) => string) | null {
    const issueStore = useIssueStore()
    if (!issueStore.readOnly) return null
    return issueStore.publicOrgSlug
      ? (sub = '') => `/public/orgs/${encodeURIComponent(issueStore.publicOrgSlug)}/docs${sub}`
      : (sub = '') => issueStore.publicProjectPath(`/docs${sub}`)
  }
  const isReadOnly = () => useIssueStore().readOnly

  async function loadSpaceCounts(opts?: { silent?: boolean }) {
    if (isReadOnly()) return
    spaceCounts.value = (await get<Record<string, number>>('/documents/stats', opts)) || {}
  }

  // spaceIds only applies to spaceId='all' — it narrows the listing to the caller's project scope.
  async function loadDocs(spaceId: string, opts?: { silent?: boolean; spaceIds?: string[] }) {
    loading.value = true
    try {
      const base = publicDocsBase()
      if (base) {
        // The public endpoints return every visible doc of the public project(s) at once; a single
        // project selected in the picker is narrowed here.
        const all = (await get<Doc[]>(base(), opts)) || []
        docs.value = spaceId && spaceId !== 'all' ? all.filter((d) => d.spaceId === spaceId) : all
        currentSpaceId.value = spaceId
        return
      }
      const scope = opts?.spaceIds?.length ? `&spaceIds=${encodeURIComponent(opts.spaceIds.join(','))}` : ''
      docs.value = (await get<Doc[]>(`/documents/docs?spaceId=${encodeURIComponent(spaceId)}${scope}`, opts)) || []
      currentSpaceId.value = spaceId
    } finally {
      loading.value = false
    }
  }

  async function searchDocs(keyword: string): Promise<Doc[]> {
    if (isReadOnly()) return []
    return (await get<Doc[]>(`/documents/docs/search?keyword=${encodeURIComponent(keyword)}`)) || []
  }

  async function getDoc(spaceId: string, docId: string): Promise<Doc> {
    const base = publicDocsBase()
    if (base) {
      const issueStore = useIssueStore()
      // The org-wide public route needs the project (space) in the path; the single-project one does not.
      const path = issueStore.publicOrgSlug
        ? base(`/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}`)
        : base(`/${encodeURIComponent(docId)}`)
      return await get<Doc>(path)
    }
    return await get<Doc>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}`)
  }

  // Share-link lookup by doc code (e.g. DEV-1).
  async function getDocByCode(code: string): Promise<Doc> {
    return await get<Doc>(`/documents/code/${encodeURIComponent(code)}`)
  }

  async function listDocsByUser(userId: string): Promise<Doc[]> {
    return (await get<Doc[]>(`/documents/docs/by-user/${encodeURIComponent(userId)}`)) || []
  }

  async function listTags(): Promise<string[]> {
    if (isReadOnly()) return []
    return (await get<string[]>('/documents/tags')) || []
  }

  async function createDoc(payload: Partial<Doc> & { title: string }): Promise<Doc> {
    const doc = await post<Doc>('/documents/docs', payload)
    // The all-spaces list holds docs from every space, so a new doc belongs in it whatever its space.
    if (doc.spaceId === currentSpaceId.value || currentSpaceId.value === 'all') {
      const { bodyHtml, ...meta } = doc
      docs.value.push(meta)
    }
    spaceCounts.value[doc.spaceId] = (spaceCounts.value[doc.spaceId] || 0) + 1
    return doc
  }

  async function updateDoc(spaceId: string, docId: string, updates: Partial<Doc>): Promise<Doc> {
    const doc = await patch<Doc>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}`, updates)
    const i = docs.value.findIndex((d) => d.id === docId)
    if (i >= 0) {
      const { bodyHtml, ...meta } = doc
      docs.value[i] = meta
    }
    return doc
  }

  // Moves a doc (and its subtree) to another space; versions/comments/reactions travel along.
  async function moveDoc(spaceId: string, docId: string, targetSpaceId: string): Promise<Doc> {
    const doc = await post<Doc>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/move`, { targetSpaceId })
    await loadSpaceCounts({ silent: true }).catch(() => {})
    return doc
  }

  async function deleteDoc(spaceId: string, docId: string): Promise<void> {
    await del(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}`)
    spaceCounts.value[spaceId] = Math.max(0, (spaceCounts.value[spaceId] || 1) - 1)
    // Children were re-parented server-side — reload to pick up new parents.
    await loadDocs(spaceId, { silent: true })
  }

  async function reorderDocs(spaceId: string, items: Array<{ id: string; parentId?: string | null; order?: number }>): Promise<void> {
    docs.value = (await post<Doc[]>('/documents/docs/reorder', { spaceId, items })) || []
  }

  async function listVersions(spaceId: string, docId: string): Promise<DocVersion[]> {
    if (isReadOnly()) return []
    return (await get<DocVersion[]>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/versions`)) || []
  }

  async function getVersion(spaceId: string, docId: string, ts: string): Promise<DocVersion> {
    return await get<DocVersion>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/versions/${encodeURIComponent(ts)}`)
  }

  async function restoreVersion(spaceId: string, docId: string, ts: string): Promise<Doc> {
    const doc = await post<Doc>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/restore`, { ts })
    const i = docs.value.findIndex((d) => d.id === docId)
    if (i >= 0) {
      const { bodyHtml, ...meta } = doc
      docs.value[i] = meta
    }
    return doc
  }

  async function listBacklinks(spaceId: string, docId: string): Promise<DocBacklink[]> {
    if (isReadOnly()) return []
    return (await get<DocBacklink[]>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/backlinks`)) || []
  }

  async function listComments(spaceId: string, docId: string): Promise<DocComment[]> {
    if (isReadOnly()) return []
    return (await get<DocComment[]>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/comments`)) || []
  }

  // extra.id lets the caller presign comment attachments before the comment exists
  // (issue comment flow); extra.attachments carries the uploaded metadata.
  async function addComment(spaceId: string, docId: string, body: string, extra?: { id?: string; attachments?: DocAttachment[] }): Promise<DocComment> {
    return await post<DocComment>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/comments`, { body, ...(extra || {}) })
  }

  async function updateComment(spaceId: string, docId: string, commentId: string, body: string, attachments?: DocAttachment[]): Promise<DocComment> {
    const payload: Record<string, unknown> = { body }
    if (Array.isArray(attachments)) payload.attachments = attachments
    return await patch<DocComment>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/comments/${encodeURIComponent(commentId)}`, payload)
  }

  // ── attachments ──

  async function uploadDocAttachments(spaceId: string, docId: string, files: File[]): Promise<void> {
    if (!files.length) return
    const fileMeta = files.map((f) => ({ fileName: f.name, fileSize: f.size, contentType: f.type }))
    const result = await post<Array<{ id: string; fileName: string; contentType?: string; uploadUrl: string }>>(
      `/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/attachments/upload-urls`, { files: fileMeta },
    )
    for (let i = 0; i < result.length; i++) {
      await fetch(result[i]!.uploadUrl, { method: 'PUT', body: files[i]!, headers: { 'Content-Type': result[i]!.contentType || files[i]!.type || 'application/octet-stream' } })
    }
  }

  async function deleteDocAttachment(spaceId: string, docId: string, attachmentId: string): Promise<void> {
    await del(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/attachments/${encodeURIComponent(attachmentId)}`)
  }

  async function getDocAttachmentUrl(spaceId: string, docId: string, attachmentId: string): Promise<string> {
    const r = await get<{ url: string }>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/attachments/${encodeURIComponent(attachmentId)}/url`)
    return r.url
  }

  // Presign + PUT to S3; returns metadata to persist on the comment.
  async function uploadCommentAttachments(spaceId: string, docId: string, commentId: string, files: File[]): Promise<DocAttachment[]> {
    if (!files.length) return []
    const fileMeta = files.map((f) => ({ fileName: f.name, fileSize: f.size, contentType: f.type }))
    const result = await post<Array<DocAttachment & { uploadUrl: string }>>(
      `/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/comments/upload-urls`, { commentId, files: fileMeta },
    )
    for (let i = 0; i < result.length; i++) {
      await fetch(result[i]!.uploadUrl, { method: 'PUT', body: files[i]!, headers: { 'Content-Type': result[i]!.contentType || files[i]!.type || 'application/octet-stream' } })
    }
    return result.map(({ uploadUrl, ...meta }) => meta)
  }

  async function getCommentAttachmentUrl(spaceId: string, docId: string, commentId: string, attachmentId: string): Promise<string> {
    const r = await get<{ url: string }>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/comments/${encodeURIComponent(commentId)}/attachments/${encodeURIComponent(attachmentId)}/url`)
    return r.url
  }

  async function deleteComment(spaceId: string, docId: string, commentId: string): Promise<void> {
    await del(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/comments/${encodeURIComponent(commentId)}`)
  }

  async function getReactions(spaceId: string, docId: string): Promise<DocReactions> {
    if (isReadOnly()) return { like: 0, dislike: 0, mine: null }
    return await get<DocReactions>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/reactions`)
  }

  async function setReaction(spaceId: string, docId: string, value: 'like' | 'dislike' | null): Promise<DocReactions> {
    const r = await put<DocReactions>(`/documents/docs/${encodeURIComponent(spaceId)}/${encodeURIComponent(docId)}/reaction`, { value })
    // Keep the list row counters in sync with the just-changed reaction.
    const i = docs.value.findIndex((d) => d.id === docId)
    if (i >= 0) docs.value[i] = { ...docs.value[i]!, likeCount: r.like, dislikeCount: r.dislike }
    return r
  }

  function reset() {
    docs.value = []
    currentSpaceId.value = ''
    spaceCounts.value = {}
  }

  return {
    docs, currentSpaceId, loading, spaceCounts, loadSpaceCounts,
    loadDocs, searchDocs, getDoc, getDocByCode, listDocsByUser, listTags,
    createDoc, updateDoc, deleteDoc, moveDoc, reorderDocs,
    listVersions, getVersion, restoreVersion, listBacklinks,
    listComments, addComment, updateComment, deleteComment, getReactions, setReaction,
    uploadDocAttachments, deleteDocAttachment, getDocAttachmentUrl, uploadCommentAttachments, getCommentAttachmentUrl,
    reset,
  }
})
