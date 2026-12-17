<script setup lang="ts">
import { computed, ref, reactive, watch, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useIssueStore } from '@/stores/issueStore'
import Skeleton from '@/components/Skeleton.vue'
import DateField from '@/components/DateField.vue'
import UserAvatar from '@/components/UserAvatar.vue'
import { useAuthStore } from '@/stores/authStore'
import { useIssueViewStore, type IssueViewMode } from '@/stores/issueViewStore'
import { useOrgStore } from '@/stores/orgStore'
import type { Issue, IssueStatus } from '@/types/issue'
import { statusLabelMap, statusHexMap, statusToneMap, priorityLabelMap, priorityToneMap, typeLabelMap, typeToneMap, formatShortDate, formatLongDate, getDueText, priorityIcon, getStatusCategory, statusCatIcon } from '@/utils/issue'
import { navIcon, actionIcon } from '@/utils/uiIcons'
import { renderActivity } from '@/utils/activityLabel'
import { isStrongPassword } from '@/utils/password'
import { isStandalone } from '@/utils/standalone'
import { scopeDescKey, scopeLabelKey } from '@/utils/scopes'
import IssueDetailModal from '@/components/IssueDetailModal.vue'
import { useOpenIssue } from '@/composables/useOpenIssue'
import { useIssuePermission } from '@/composables/useIssuePermission'
import LangIcon from '@/components/LangIcon.vue'
import HeaderFilter from '@/components/HeaderFilter.vue'
import ThemeSettings from '@/components/ThemeSettings.vue'
import WorkScheduleSettings from '@/components/WorkScheduleSettings.vue'
import { useDialog } from '@/stores/dialogStore'
import { get, post, del, patch as apiPatch } from '@/api/client'
import { useDocStore, type Doc } from '@/stores/docStore'
import { formatDate } from '@/i18n/format'
import { setLocale, getLocale, type SupportedLocale } from '@/i18n'
import { isTauri } from '@/utils/tauri'
import { readToken } from '@/utils/windowSession'
import { openLinksInternally, setOpenLinksInternally } from '@/utils/linkOpen'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'
import { buildAgentConnect, resolveApiBase } from '@/utils/agentConnect'
import AgentConnectGuide from '@/components/AgentConnectGuide.vue'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('user-profile-collapsed')

interface ApiTokenInfo {
  id: string
  name: string
  prefix: string
  scopes: string[]
  createdAt: string | null
  expiresAt: string | null
  lastUsedAt: string | null
  // Set for tokens an app obtained through the OAuth device flow, so a grant made on the approval
  // screen is distinguishable here from a token the user typed out themselves.
  clientName?: string | null
  clientId?: string | null
  grantType?: string | null
  relayDeviceId?: string | null
  consentedAt?: string | null
}

const { t, te } = useI18n()
const dialog = useDialog()
const route = useRoute()
const router = useRouter()
const issueStore = useIssueStore()
const authStore = useAuthStore()
const issueViewStore = useIssueViewStore()
function onIssueViewChange(e: Event) {
  issueViewStore.setMode((e.target as HTMLSelectElement).value as IssueViewMode)
}
const orgStore = useOrgStore()

const userId = computed(() => route.params.id as string)
const member = computed(() => issueStore.assignees.find(a => a.id === userId.value))
const isMe = computed(() => userId.value === authStore.currentUser?.userId)
// Inviting into an org is an org-manager action, matching the server-side check (SEC-02). Showing
// the card to plain members would only produce a button that always 403s.
const canInvite = computed(() => {
  const u = authStore.currentUser as any
  if (u?.platformRole === 'platform_admin') return true
  const role = orgStore.activeOrgRole
  return role === 'owner' || role === 'admin' || u?.userRole === 'master'
})

// ── authored docs ──
const docStore = useDocStore()
const authoredDocs = ref<Doc[]>([])
const docsLoading = ref(false)
const docsPage = ref(0)
const DOCS_PER = 8
const docsPages = computed(() => Math.max(1, Math.ceil(authoredDocs.value.length / DOCS_PER)))
const docsSlice = computed(() => authoredDocs.value.slice(docsPage.value * DOCS_PER, (docsPage.value + 1) * DOCS_PER))
async function loadAuthoredDocs() {
  if (!userId.value) { authoredDocs.value = []; return }
  docsLoading.value = true
  try {
    authoredDocs.value = await docStore.listDocsByUser(userId.value)
  } catch {
    authoredDocs.value = []
  } finally {
    docsLoading.value = false
  }
}
watch(userId, () => { docsPage.value = 0; loadAuthoredDocs() }, { immediate: true })
function openDoc(d: Doc) {
  router.push({ name: 'docs', params: { spaceId: d.spaceId, docId: d.id } })
}

const changeColor = async (e: Event) => {
  const color = (e.target as HTMLInputElement).value
  // With an active org, and for your own profile, change the per-org color. Otherwise the global one.
  const orgId = orgStore.activeOrgId
  if (orgId && isMe.value) {
    await apiPatch(`/orgs/${orgId}/me/profile`, { color })
    await orgStore.fetchMemberships()
    await issueStore.loadMeta(true)
  } else {
    await issueStore.updateAssignee(userId.value, { color })
  }
}

// ── profile photo ──
const avatarMenuOpen = ref(false)
const photoUploading = ref(false)
const photoError = ref('')
const photoInput = ref<HTMLInputElement | null>(null)
const colorInput = ref<HTMLInputElement | null>(null)

const openAvatarMenu = () => {
  if (!isMe.value) return
  avatarMenuOpen.value = !avatarMenuOpen.value
}
const closeAvatarMenu = () => { avatarMenuOpen.value = false }
const triggerPhotoPick = () => { photoInput.value?.click(); avatarMenuOpen.value = false }
const triggerColorPick = () => { colorInput.value?.click(); avatarMenuOpen.value = false }

const AVATAR_OUTPUT_SIZE = 256

const resizeAvatar = (file: File): Promise<Blob> => {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(url)
      const side = Math.min(img.width, img.height)
      const sx = (img.width - side) / 2
      const sy = (img.height - side) / 2
      const canvas = document.createElement('canvas')
      canvas.width = AVATAR_OUTPUT_SIZE
      canvas.height = AVATAR_OUTPUT_SIZE
      const ctx = canvas.getContext('2d')
      if (!ctx) { reject(new Error(t('views.userProfile.photo.errors.canvasFail'))); return }
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_OUTPUT_SIZE, AVATAR_OUTPUT_SIZE)
      canvas.toBlob(
        (blob) => blob ? resolve(blob) : reject(new Error(t('views.userProfile.photo.errors.imageConvertFail'))),
        'image/jpeg',
        0.9
      )
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(t('views.userProfile.photo.errors.imageLoadFail'))) }
    img.src = url
  })
}

const onPhotoPicked = async (e: Event) => {
  const file = (e.target as HTMLInputElement).files?.[0]
  ;(e.target as HTMLInputElement).value = ''
  if (!file) return
  if (!/^image\//.test(file.type)) { photoError.value = t('views.userProfile.photo.errors.typeOnlyImage'); return }
  if (file.size > 10 * 1024 * 1024) { photoError.value = t('views.userProfile.photo.errors.sizeMax10MB'); return }
  photoError.value = ''
  photoUploading.value = true
  try {
    const blob = await resizeAvatar(file)
    const fileName = file.name.replace(/\.[^.]+$/, '') + '.jpg'
    const contentType = 'image/jpeg'
    const { uploadUrl, photoKey } = await post<{ uploadUrl: string; photoKey: string }>(
      '/auth/me/photo/upload-url',
      { fileName, contentType, fileSize: blob.size }
    )
    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      body: blob,
    })
    if (!res.ok) throw new Error(t('views.userProfile.photo.errors.uploadFailed'))
    const orgId = orgStore.activeOrgId
    if (orgId && isMe.value) {
      await apiPatch(`/orgs/${orgId}/me/profile`, { photoKey })
      await orgStore.fetchMemberships()
    } else {
      await apiPatch('/auth/me/photo', { photoKey })
    }
    await issueStore.loadMeta(true)
  } catch (err: any) {
    photoError.value = err?.message || t('views.userProfile.photo.errors.uploadFailed')
  } finally {
    photoUploading.value = false
  }
}

const removePhoto = async () => {
  avatarMenuOpen.value = false
  if (!(await dialog.confirm({ message: t('views.userProfile.photo.deleteConfirm'), danger: true }))) return
  photoError.value = ''
  photoUploading.value = true
  try {
    const orgId = orgStore.activeOrgId
    if (orgId && isMe.value) {
      await apiPatch(`/orgs/${orgId}/me/profile`, { photoKey: null })
      await orgStore.fetchMemberships()
    } else {
      await del('/auth/me/photo')
    }
    await issueStore.loadMeta(true)
  } catch (err: any) {
    photoError.value = err?.message || t('views.userProfile.photo.errors.deleteFailed')
  } finally {
    photoUploading.value = false
  }
}

// language settings
const currentLocale = ref<SupportedLocale>(getLocale())
const localeSaving = ref(false)
const localeError = ref('')
const onLocaleChange = async (e: Event) => {
  const v = (e.target as HTMLSelectElement).value as SupportedLocale
  if (v === currentLocale.value) return
  const prev = currentLocale.value
  currentLocale.value = v
  setLocale(v)
  localeSaving.value = true
  localeError.value = ''
  try {
    await apiPatch('/auth/me', { locale: v })
    if (authStore.currentUser) (authStore.currentUser as any).locale = v
  } catch (err: any) {
    currentLocale.value = prev
    setLocale(prev)
    localeError.value = err?.message || t('views.userProfile.locale.saveFailed')
  } finally {
    localeSaving.value = false
  }
}

// personal notification webhook
const webhookUrlInput = ref<string>('')
const webhookSaving = ref(false)
const workScheduleRef = ref<InstanceType<typeof WorkScheduleSettings> | null>(null)
const webhookSaved = ref(false)
const webhookError = ref('')
watch(() => authStore.currentUser, (u) => {
  webhookUrlInput.value = (u as any)?.webhookUrl || ''
}, { immediate: true })
const saveWebhook = async () => {
  if (webhookSaving.value) return
  webhookSaving.value = true
  webhookSaved.value = false
  webhookError.value = ''
  try {
    const v = webhookUrlInput.value.trim()
    await apiPatch('/auth/me', { webhookUrl: v })
    if (authStore.currentUser) (authStore.currentUser as any).webhookUrl = v || null
    webhookSaved.value = true
    setTimeout(() => { webhookSaved.value = false }, 2000)
  } catch (e: any) {
    webhookError.value = e?.message || ''
  } finally {
    webhookSaving.value = false
  }
}

// personal Chatto (chatto.run) notification — ConnectRPC CreateMessage (server URL + bot token + room id)
const chattoServerUrlInput = ref<string>('')
const chattoTokenInput = ref<string>('')
const chattoRoomIdInput = ref<string>('')
const chattoNotifyEnabled = ref<boolean>(true)
const chattoTokenSet = ref<boolean>(false)
const chattoSaving = ref(false)
const chattoSaved = ref(false)
const chattoError = ref('')
watch(() => authStore.currentUser, (u) => {
  chattoServerUrlInput.value = (u as any)?.chattoServerUrl || ''
  chattoRoomIdInput.value = (u as any)?.chattoRoomId || ''
  chattoNotifyEnabled.value = (u as any)?.chattoNotifyEnabled !== false
  chattoTokenSet.value = (u as any)?.chattoTokenSet === true
  chattoTokenInput.value = ''
}, { immediate: true })
const saveChatto = async () => {
  if (chattoSaving.value) return
  chattoSaving.value = true
  chattoSaved.value = false
  chattoError.value = ''
  try {
    const body: Record<string, unknown> = {
      chattoServerUrl: chattoServerUrlInput.value.trim(),
      chattoRoomId: chattoRoomIdInput.value.trim(),
      chattoNotifyEnabled: chattoNotifyEnabled.value,
    }
    // The server never returns the token, so only send it when one was typed (blank keeps the
    // existing value).
    const token = chattoTokenInput.value.trim()
    if (token) body.chattoToken = token
    await apiPatch('/auth/me', body)
    if (authStore.currentUser) {
      const u = authStore.currentUser as any
      u.chattoServerUrl = body.chattoServerUrl || null
      u.chattoRoomId = body.chattoRoomId || null
      u.chattoNotifyEnabled = chattoNotifyEnabled.value
      if (token) { u.chattoTokenSet = true; chattoTokenSet.value = true }
    }
    chattoTokenInput.value = ''
    chattoSaved.value = true
    setTimeout(() => { chattoSaved.value = false }, 2000)
  } catch (e: any) {
    chattoError.value = e?.message || ''
  } finally {
    chattoSaving.value = false
  }
}

// ── My per-org display name — an override on the active org's membership (photo and color are
// edited per-org from the avatar menu at the top) ──
const orgpName = ref('')
const orgpSaving = ref(false)
const orgpSaved = ref(false)
const orgpError = ref('')

// When the active org (membership) changes, reset the form to that org's values.
watch(() => orgStore.activeMembership, (m) => {
  orgpName.value = m?.displayName || ''
  orgpError.value = ''
}, { immediate: true })

const saveOrgProfile = async () => {
  const orgId = orgStore.activeOrgId
  if (!orgId || orgpSaving.value) return
  orgpSaving.value = true
  orgpError.value = ''
  orgpSaved.value = false
  try {
    await apiPatch(`/orgs/${orgId}/me/profile`, { displayName: orgpName.value.trim() || null })
    // Refresh the membership (how you appear in the sidebar) and the assignee list (global display).
    await orgStore.fetchMemberships()
    await issueStore.loadMeta(true)
    orgpSaved.value = true
    setTimeout(() => { orgpSaved.value = false }, 2000)
  } catch (e: any) {
    orgpError.value = e?.message || t('views.userProfile.photo.errors.uploadFailed')
  } finally {
    orgpSaving.value = false
  }
}

// Slack DM notification toggle (shown only when slackUserId is linked via Slack login)
const slackConnected = computed(() => !!authStore.currentUser?.slackUserId)
const slackNotifyEnabled = ref<boolean>(true)
const slackSaving = ref(false)
watch(() => authStore.currentUser, (u) => {
  slackNotifyEnabled.value = u?.slackNotifyEnabled !== false
}, { immediate: true })
const toggleSlackNotify = async () => {
  if (slackSaving.value) return
  const next = !slackNotifyEnabled.value
  slackSaving.value = true
  try {
    await apiPatch('/auth/me', { slackNotifyEnabled: next })
    slackNotifyEnabled.value = next
    if (authStore.currentUser) (authStore.currentUser as any).slackNotifyEnabled = next
  } catch {
    /* keep state on toggle failure */
  } finally {
    slackSaving.value = false
  }
}

// Issue email opt-in toggle
const emailNotifyEnabled = ref<boolean>(false)
const emailSaving = ref(false)
watch(() => authStore.currentUser, (u) => {
  emailNotifyEnabled.value = u?.emailNotify === true
}, { immediate: true })
const toggleEmailNotify = async () => {
  if (emailSaving.value) return
  const next = !emailNotifyEnabled.value
  emailSaving.value = true
  try {
    await apiPatch('/auth/me', { emailNotify: next })
    emailNotifyEnabled.value = next
    if (authStore.currentUser) (authStore.currentUser as any).emailNotify = next
  } catch {
    /* keep state on toggle failure */
  } finally {
    emailSaving.value = false
  }
}

// Which event types go to your personal webhook/Slack/email. The in-app inbox always shows
// everything; this setting filters external channels only.
// "member" (membership events such as signup approval requests) appears only for masters.
const NOTIFY_EVENT_KEYS = ['assigned', 'commented', 'mentioned', 'updated'] as const
const MASTER_NOTIFY_EVENT_KEYS = ['member'] as const
const visibleNotifyEventKeys = computed<string[]>(() =>
  authStore.isMaster ? [...NOTIFY_EVENT_KEYS, ...MASTER_NOTIFY_EVENT_KEYS] : [...NOTIFY_EVENT_KEYS]
)
const notifyEventsSelected = ref<string[]>([...NOTIFY_EVENT_KEYS])
const notifyEventsSaving = ref(false)
watch(() => authStore.currentUser, (u) => {
  notifyEventsSelected.value = Array.isArray(u?.notifyEvents) ? u!.notifyEvents! : [...visibleNotifyEventKeys.value]
}, { immediate: true })
const toggleNotifyEvent = async (key: string) => {
  if (notifyEventsSaving.value) return
  const prev = notifyEventsSelected.value
  const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
  notifyEventsSaving.value = true
  try {
    await apiPatch('/auth/me', { notifyEvents: next })
    notifyEventsSelected.value = next
    if (authStore.currentUser) (authStore.currentUser as any).notifyEvents = next
  } catch {
    /* keep state on toggle failure */
  } finally {
    notifyEventsSaving.value = false
  }
}

// ── org invite (quick signup link) ──
// The backend mints a shareable invite link carrying a token (7 days, single use). The static
// /<slug>/signup URL is retired: without a token it can't get past multi-org signup
// (openSignup=false).
const generatedLink = ref('')
const generatingLink = ref(false)
const genCopyDone = ref(false)
const createInviteLink = async () => {
  if (generatingLink.value || !orgStore.activeSlug) return
  generatingLink.value = true
  try {
    const data = await post<{ link: string }>('/auth/invite-link', { orgSlug: orgStore.activeSlug })
    generatedLink.value = data.link
    genCopyDone.value = false
  } catch (e: any) {
    dialog.alert({ message: e?.message || '' })
  } finally {
    generatingLink.value = false
  }
}
const copyGeneratedLink = async () => {
  if (!generatedLink.value) return
  try {
    await navigator.clipboard.writeText(generatedLink.value)
    genCopyDone.value = true
    setTimeout(() => { genCopyDone.value = false }, 1500)
  } catch { /* ignore clipboard permission denial */ }
}
const inviteEmails = ref('')
const inviteSending = ref(false)
const sendInvites = async () => {
  if (inviteSending.value) return
  const emails = inviteEmails.value
    .split(/[\n,]/)
    .map(e => e.trim())
    .filter(e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))
  if (!emails.length) { dialog.alert({ message: t('views.userProfile.invite.noEmail') }); return }
  inviteSending.value = true
  try {
    const results = await Promise.allSettled(
      emails.map(email => post('/auth/invite', { email, orgSlug: orgStore.activeSlug }))
    )
    const sent = results.filter(r => r.status === 'fulfilled').length
    const failed = results.length - sent
    dialog.alert({ message: t('views.userProfile.invite.result', { sent, failed }) })
    if (failed === 0) inviteEmails.value = ''
  } finally {
    inviteSending.value = false
  }
}

// change password
const showTokenForm = ref(false)
const showSettingsForm = ref(false)

// Org avatar color when there's no image — the same orgId hash color OrgSwitcher uses.
const orgColorOf = (orgId: string): string => {
  let h = 0
  for (let i = 0; i < orgId.length; i++) h = (h * 31 + orgId.charCodeAt(i)) >>> 0
  return `hsl(${h % 360} 60% 55%)`
}

// Org switch — set activeOrgId, then do a full reload (org-scoped data is read via the X-Org-Id
// header at request time).
const switchOrg = (m: { orgId: string; slug: string }) => {
  if (m.orgId === orgStore.activeOrgId) return
  orgStore.setActiveOrgId(m.orgId)
  window.location.assign(`/${m.slug}`)
}

// The org to open by default at login (pinned). Clicking the already-selected one clears it, so
// you're asked at each login.
const toggleDefaultOrg = (orgId: string) => {
  if (orgStore.preferredOrgId === orgId) orgStore.clearPreferredOrg()
  else orgStore.pinPreferredOrg(orgId)
}

const INITIAL_ROUTE_KEY = 'it-initial-route'
const initialRouteOptions = computed(() => [
  { value: 'dashboard',         label: t('views.userProfile.initialRoute.dashboard') },
  { value: 'profile',           label: t('views.userProfile.initialRoute.profile') },
  { value: 'issues-todo',       label: t('views.userProfile.initialRoute.myTodo') },
  { value: 'issues-inprogress', label: t('views.userProfile.initialRoute.myInProgress') },
  { value: 'issues',            label: t('views.userProfile.initialRoute.issues') },
  { value: 'gantt',             label: t('views.userProfile.initialRoute.gantt') },
  { value: 'releases',          label: t('views.userProfile.initialRoute.releases') },
  { value: 'team',              label: t('views.userProfile.initialRoute.team') },
  { value: 'last',              label: t('views.userProfile.initialRoute.last') },
])
const initialRouteValue = ref(localStorage.getItem(INITIAL_ROUTE_KEY) || 'dashboard')
const saveInitialRoute = () => localStorage.setItem(INITIAL_ROUTE_KEY, initialRouteValue.value)

const INBOX_AUTO_OPEN_KEY = 'it-inbox-auto-open'
const inboxAutoOpenEnabled = ref(localStorage.getItem(INBOX_AUTO_OPEN_KEY) !== 'false')
const toggleInboxAutoOpen = () => {
  inboxAutoOpenEnabled.value = !inboxAutoOpenEnabled.value
  localStorage.setItem(INBOX_AUTO_OPEN_KEY, String(inboxAutoOpenEnabled.value))
}
// Desktop only: a browser has no in-app window to open links in.
const isDesktopApp = isTauri()
const toggleOpenLinksInternally = () => setOpenLinksInternally(!openLinksInternally.value)

const apiDocsUrl = computed(() => {
  const base = String((import.meta as any).env?.VITE_API_URL || 'http://localhost:4000/api').replace(/\/$/, '')
  const token = readToken() || ''
  return token ? `${base}/docs?token=${encodeURIComponent(token)}` : `${base}/docs`
})
const mcpUrl = computed(() => buildAgentConnect(resolveApiBase(), window.location.origin).mcpUrl)
const showConnectGuide = ref(false)
const mcpCopyDone = ref(false)
async function copyMcpUrl() {
  try {
    await navigator.clipboard.writeText(mcpUrl.value)
    mcpCopyDone.value = true
    setTimeout(() => { mcpCopyDone.value = false }, 1500)
  } catch { /* ignore clipboard permission denial */ }
}
const pwCurrent = ref('')
const pwNew = ref('')
const pwConfirm = ref('')
const pwError = ref('')
const pwSuccess = ref('')
const pwLoading = ref(false)

const closePwForm = () => {
  pwCurrent.value = ''
  pwNew.value = ''
  pwConfirm.value = ''
  pwError.value = ''
  pwSuccess.value = ''
}

const changePw = async () => {
  pwError.value = ''
  pwSuccess.value = ''
  if (pwNew.value !== pwConfirm.value) { pwError.value = t('views.userProfile.password.errors.mismatch'); return }
  if (!isStrongPassword(pwNew.value)) { pwError.value = t('auth.password.rule'); return }
  pwLoading.value = true
  try {
    const { patch } = await import('@/api/client')
    await patch('/auth/me/password', { currentPassword: pwCurrent.value, newPassword: pwNew.value })
    pwSuccess.value = t('views.userProfile.password.success')
    setTimeout(async () => {
      const authStore = useAuthStore()
      await authStore.logout()
      router.push('/login')
    }, 2000)
  } catch (e: any) {
    pwError.value = e.message || t('views.userProfile.password.errors.changeFailed')
  }
  pwLoading.value = false
}
// ── Logout (own profile) ──
const doLogout = async () => {
  try { await authStore.logout() } catch { /* ignore */ }
  issueStore.resetAll()
  router.push('/login')
}

// ── API token ──
const tokens = ref<ApiTokenInfo[]>([])
// The server owns the scope catalog (GET /auth/me/tokens returns it), so this screen cannot drift
// from what a token can actually be granted. The seed is only what to show before the first load.
const scopeCatalog = ref<string[]>(['issues:read', 'issues:write', 'issues:delete', 'comments:write', 'webhooks:admin', 'triggers:admin', 'agents:admin', 'config:admin'])
const defaultScopes = ref<string[]>(['issues:read', 'issues:write', 'comments:write'])
const tokenNewScopes = ref<string[]>([...defaultScopes.value])
const tokensLoading = ref(false)
const tokensError = ref('')
const tokenNewName = ref('')
const tokenExpireMode = ref<'never' | '30d' | '90d' | '1y' | 'custom'>('never')
const tokenCustomDate = ref('')
const tokenCreating = ref(false)
const tokenCreated = ref<{ token: string; info: ApiTokenInfo } | null>(null)
const tokenCopyDone = ref(false)

const loadTokens = async () => {
  if (!isMe.value) return
  tokensLoading.value = true
  tokensError.value = ''
  try {
    const res = await get<{ tokens: ApiTokenInfo[]; scopes?: string[]; defaultScopes?: string[] }>('/auth/me/tokens')
    tokens.value = res.tokens || []
    if (res.scopes?.length) scopeCatalog.value = res.scopes
    if (res.defaultScopes?.length) {
      defaultScopes.value = res.defaultScopes
      if (!tokenTouchedScopes.value) tokenNewScopes.value = [...res.defaultScopes]
    }
  } catch (e: any) {
    tokensError.value = e.message || t('views.userProfile.token.errors.fetchFailed')
  } finally {
    tokensLoading.value = false
  }
}

const computeExpiresAt = (): string | null => {
  if (tokenExpireMode.value === 'never') return null
  if (tokenExpireMode.value === 'custom') {
    if (!tokenCustomDate.value) return null
    // yyyy-mm-dd → 23:59:59.999 UTC on that date
    const d = new Date(tokenCustomDate.value + 'T23:59:59.999Z')
    return d.toISOString()
  }
  const days = tokenExpireMode.value === '30d' ? 30 : tokenExpireMode.value === '90d' ? 90 : 365
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString()
}

const createToken = async () => {
  tokensError.value = ''
  if (!tokenNewName.value.trim()) { tokensError.value = t('views.userProfile.token.errors.nameRequired'); return }
  // The server substitutes its defaults for an empty list, so an unticked form would quietly issue a
  // read/write token rather than the nothing the user asked for.
  if (!tokenNewScopes.value.length) { tokensError.value = t('views.userProfile.token.errors.scopeRequired'); return }
  tokenCreating.value = true
  try {
    const body: Record<string, any> = { name: tokenNewName.value.trim(), scopes: [...tokenNewScopes.value] }
    const exp = computeExpiresAt()
    body.expiresAt = exp // null means no expiry
    const res = await post<{ token: string; info: ApiTokenInfo }>('/auth/me/tokens', body)
    tokenCreated.value = res
    showConnectGuide.value = true
    tokenNewName.value = ''
    tokenExpireMode.value = 'never'
    tokenCustomDate.value = ''
    tokenNewScopes.value = [...defaultScopes.value]
    tokenTouchedScopes.value = false
    await loadTokens()
  } catch (e: any) {
    tokensError.value = e.message || t('views.userProfile.token.errors.createFailed')
  } finally {
    tokenCreating.value = false
  }
}

// Which token is being edited, and the selection in progress for it.
const tokenEditId = ref('')
const tokenEditScopes = ref<string[]>([])
const tokenEditSaving = ref(false)

const startEditScopes = (tk: ApiTokenInfo) => {
  tokensError.value = ''
  tokenEditId.value = tk.id
  tokenEditScopes.value = [...(tk.scopes || [])]
}
const cancelEditScopes = () => { tokenEditId.value = ''; tokenEditScopes.value = [] }

const toggleEditScope = (scope: string) => {
  const i = tokenEditScopes.value.indexOf(scope)
  if (i >= 0) tokenEditScopes.value.splice(i, 1)
  else tokenEditScopes.value.push(scope)
}

// A token an app holds through an OAuth grant may only lose permissions — its scope list is what the
// consent screen showed. The server refuses a widening either way; disabling the box here is so the
// rule is visible rather than only discovered on submit.
const canSelectEditScope = (tk: ApiTokenInfo, scope: string) =>
  !tk.grantType || (tk.scopes || []).includes(scope)

const saveEditScopes = async (tk: ApiTokenInfo) => {
  if (!tokenEditScopes.value.length) { tokensError.value = t('views.userProfile.token.errors.scopeRequired'); return }
  tokenEditSaving.value = true
  tokensError.value = ''
  try {
    await apiPatch(`/auth/me/tokens/${tk.id}`, { scopes: [...tokenEditScopes.value] })
    cancelEditScopes()
    await loadTokens()
  } catch (e: any) {
    tokensError.value = e.message || t('views.userProfile.token.errors.updateFailed')
  } finally {
    tokenEditSaving.value = false
  }
}

// Tracks whether the user has changed the selection, so a late catalog load does not overwrite it.
const tokenTouchedScopes = ref(false)
const toggleTokenScope = (scope: string) => {
  tokenTouchedScopes.value = true
  const i = tokenNewScopes.value.indexOf(scope)
  if (i >= 0) tokenNewScopes.value.splice(i, 1)
  else tokenNewScopes.value.push(scope)
}
const scopeName = (scope: string) => (te(scopeLabelKey(scope)) ? t(scopeLabelKey(scope)) : scope)
// Chips read as the permission, not as the identifier. The id still matters when writing a client
// config, so the tooltip keeps it next to the plain-language effect.
const scopeHint = (scope: string) => {
  const desc = te(scopeDescKey(scope)) ? t(scopeDescKey(scope)) : ''
  return desc ? `${scope} — ${desc}` : scope
}

const copyCreatedToken = async () => {
  if (!tokenCreated.value) return
  try {
    await navigator.clipboard.writeText(tokenCreated.value.token)
    tokenCopyDone.value = true
    setTimeout(() => { tokenCopyDone.value = false }, 1500)
  } catch { /* ignore */ }
}

const dismissCreatedToken = () => { tokenCreated.value = null; tokenCopyDone.value = false }

const deleteToken = async (tk: ApiTokenInfo) => {
  const id = tk.id
  const message = tk.relayDeviceId ? t('views.userProfile.token.relayRevokeConfirm') : t('views.userProfile.token.revokeConfirm')
  if (!(await dialog.confirm({ message, danger: true }))) return
  try {
    await del(`/auth/me/tokens/${id}`)
    await loadTokens()
  } catch (e: any) {
    tokensError.value = e.message || t('views.userProfile.token.errors.deleteFailed')
  }
}

// Bulk deletion: checked rows, or every expired row. Both go through one endpoint.
// Checkboxes only appear in selection mode, so the normal list stays uncluttered.
const tokenSelectMode = ref(false)
const selectedTokenIds = ref<string[]>([])
const setTokenSelectMode = (on: boolean) => {
  tokenSelectMode.value = on
  selectedTokenIds.value = []
}
const expiredTokenIds = computed(() => tokens.value.filter(tk => isExpired(tk.expiresAt)).map(tk => tk.id))
const allTokensSelected = computed(() => tokens.value.length > 0 && selectedTokenIds.value.length === tokens.value.length)
const toggleTokenSelected = (id: string) => {
  const i = selectedTokenIds.value.indexOf(id)
  if (i >= 0) selectedTokenIds.value.splice(i, 1)
  else selectedTokenIds.value.push(id)
}
const toggleAllTokensSelected = () => {
  selectedTokenIds.value = allTokensSelected.value ? [] : tokens.value.map(tk => tk.id)
}
// A reload drops rows that no longer exist, so the selection must not keep pointing at them.
watch(tokens, (list) => {
  const ids = new Set(list.map(tk => tk.id))
  selectedTokenIds.value = selectedTokenIds.value.filter(id => ids.has(id))
  if (!list.length) tokenSelectMode.value = false
})
const tokensBulkDeleting = ref(false)
const bulkDeleteTokens = async (ids: string[], confirmKey: string) => {
  if (!ids.length) return
  if (!(await dialog.confirm({ message: t(confirmKey, { count: ids.length }), danger: true }))) return
  tokensBulkDeleting.value = true
  tokensError.value = ''
  try {
    await post('/auth/me/tokens/bulk-delete', { ids })
    setTokenSelectMode(false)
    await loadTokens()
  } catch (e: any) {
    tokensError.value = e.message || t('views.userProfile.token.errors.deleteFailed')
  } finally {
    tokensBulkDeleting.value = false
  }
}

const fmtTokenDate = (s: string | null) => s ? formatDate(s, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'
const isExpired = (s: string | null) => s ? new Date(s).getTime() < Date.now() : false

watch(isMe, (me) => { if (me) loadTokens() }, { immediate: true })
const profileIssues = ref<Issue[]>([])
const statsIssues = ref<Issue[]>([])
const profileLoading = ref(false)
const pageLoadDir = ref<'prev' | 'next' | null>(null)
const allIssuesTotal = ref(0)
const allIssuesTotalPages = ref(1)
const ALL_PER = 10
const allPage = ref(0)
const loadPageIssues = async (page: number, dir?: 'prev' | 'next') => {
  if (!userId.value) return
  profileLoading.value = true
  pageLoadDir.value = dir ?? null
  try {
    const res = await issueStore.searchIssuesPaged({ assigneeId: userId.value, pageSize: ALL_PER, page: page + 1 })
    profileIssues.value = res.items as Issue[]
    allIssuesTotal.value = res.total ?? 0
    allIssuesTotalPages.value = res.totalPages ?? 1
  } finally {
    profileLoading.value = false
    pageLoadDir.value = null
  }
}
const goPage = (dir: 'prev' | 'next') => {
  allPage.value += dir === 'next' ? 1 : -1
  loadPageIssues(allPage.value, dir)
}
// pager page 0 is populated by loadActivities; reset state only here.
watch(userId, () => { allPage.value = 0 })

// event dispatched by the App.vue header refresh button. re-fetches all APIs without a full page reload.
// loadActivities refreshes the activity log + statsIssues (input for derived issue stats),
// loadPageIssues refreshes the paged issues. loadDashboardStats is a safety net to avoid stale cache.
const onProfileRefresh = async () => {
  await Promise.all([
    issueStore.loadMeta(true).catch(() => {}),
    issueStore.loadDashboardStats({ force: true }).catch(() => {}),
    isMe.value ? loadTokens().catch(() => {}) : Promise.resolve(),
    loadActivities().catch(() => {}),
    // loadActivities also refreshes the pager card (page 0); only re-fetch when on a later page.
    allPage.value > 0 ? loadPageIssues(allPage.value).catch(() => {}) : Promise.resolve(),
  ])
}

onMounted(() => {
  // pager page 0 is populated by loadActivities (member watcher with immediate:true);
  // no separate loadPageIssues(0) call here to avoid a duplicate /search request on mount.
  if (typeof document !== 'undefined') {
    document.addEventListener('click', closeAvatarMenu)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('profile:refresh', onProfileRefresh)
  }
})
onUnmounted(() => {
  if (typeof document !== 'undefined') {
    document.removeEventListener('click', closeAvatarMenu)
  }
  if (typeof window !== 'undefined') {
    window.removeEventListener('profile:refresh', onProfileRefresh)
  }
})

const teamName = computed(() => member.value?.teamId ? issueStore.getTeamName(member.value.teamId) : '')
const memberProjects = computed(() => {
  if (!member.value) return []
  return issueStore.projects.filter(p => member.value!.projectIds?.includes(p.id))
})

const todayStr = new Date().toISOString().slice(0, 10)

const myIssues = computed(() => {
  if (!member.value) return []
  const mid = member.value.id
  return statsIssues.value.filter(i => {
    if (i.parentId) return false
    const ids = (i.assigneeIds && i.assigneeIds.length) ? i.assigneeIds : (i.assigneeId ? [i.assigneeId] : [])
    return ids.includes(mid)
  })
})

const totalIssues = computed(() => allIssuesTotal.value)
const todoCount = computed(() => myIssues.value.filter(i => getStatusCategory(i.status) === 'todo').length)
const doneCount = computed(() => myIssues.value.filter(i => getStatusCategory(i.status) === 'done').length)
const blockedCount = computed(() => myIssues.value.filter(i => i.status === 'blocked').length)
const overdueCount = computed(() => {
  const today = new Date().toISOString().slice(0, 10)
  return myIssues.value.filter(i => i.endDate && i.endDate < today && getStatusCategory(i.status) !== 'done').length
})
const soonCount = computed(() => {
  const today = new Date().toISOString().slice(0, 10)
  const d = new Date(); d.setDate(d.getDate() + 7)
  const soonDate = d.toISOString().slice(0, 10)
  return myIssues.value.filter(i => i.endDate && i.endDate >= today && i.endDate <= soonDate && getStatusCategory(i.status) !== 'done').length
})
const completion = computed(() => totalIssues.value ? Math.round((doneCount.value / totalIssues.value) * 100) : 0)

const inProgress = computed(() =>
  myIssues.value.filter(i => getStatusCategory(i.status) === 'doing')
)

const statusCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const i of myIssues.value) counts.set(i.status, (counts.get(i.status) ?? 0) + 1)
  return counts
})
const categoryCounts = computed(() => {
  const counts = new Map<string, number>()
  for (const i of myIssues.value) {
    const c = getStatusCategory(i.status) || 'other'
    counts.set(c, (counts.get(c) ?? 0) + 1)
  }
  return counts
})
const categoryColor = (cat: string) => cat === 'todo' ? 'var(--neutral-400)' : cat === 'doing' ? 'var(--primary-500)' : cat === 'done' ? 'var(--success-base)' : 'var(--neutral-300)'
const categoryTone = (cat: string) => cat === 'todo' ? 'neutral' : cat === 'doing' ? 'primary' : cat === 'done' ? 'success' : 'neutral'
const catLabel = (cat: string) => cat === 'todo' ? t('category.todo') : cat === 'doing' ? t('category.doing') : cat === 'done' ? t('category.done') : cat

const projectCategoryCounts = (projectId: string) => {
  const cats = ['todo', 'doing', 'done']
  const result: Record<string, number> = {}
  for (const cat of cats) {
    result[cat] = myIssues.value.filter(i => i.projectId === projectId && getStatusCategory(i.status) === cat).length
  }
  return result
}

const myTags = computed(() => {
  const tagMap = new Map<string, number>()
  for (const issue of myIssues.value) {
    for (const tag of issue.tags || []) {
      tagMap.set(tag, (tagMap.get(tag) ?? 0) + 1)
    }
  }
  return Array.from(tagMap.entries()).sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }))
})

const goToIssues = (extra: Record<string, string> = {}) => {
  if (!member.value) return
  router.push({ path: '/issues', query: { assignee: member.value.id, ...extra } })
}

const statusColorMap: Record<string, string> = {
  neutral: 'var(--neutral-400)', info: 'var(--info-base)', primary: 'var(--primary-500)',
  warning: 'var(--warning-base)', success: 'var(--success-base)', danger: 'var(--danger-base)',
}
const getStatusColor = (status: string) => statusHexMap[status] || statusColorMap[statusToneMap[status as IssueStatus] ?? ''] || '#8490a5'

// ── activity log aggregation ──
// issue activities and audit (login etc.) events are combined into a single timeline.
// issue-related events carry issueCode etc.; audit events carry ip/userAgent.
interface ActivityEntry {
  id: string
  type: string
  description: string
  timestamp: string
  user?: string
  issueCode?: string
  issueTitle?: string
  issueId?: string
  projectId?: string
  ip?: string | null
  userAgent?: string | null
  kind?: 'issue' | 'audit'
  before?: Record<string, any> | null
  after?: Record<string, any> | null
}

const profileActivities = ref<ActivityEntry[]>([])
const activitiesLoading = ref(false)
const loadActivities = async () => {
  if (!member.value || !userId.value) return
  activitiesLoading.value = true
  try {
    const memberName = member.value.name
    const memberId = member.value.id
    // two parallel searches: (1) issues assigned to self, (2) issues where self appears as activity actor.
    // to capture cases where the user acted on sub-issues assigned to others (created/updated/commented/sub_issue_added etc.)
    // without missing any, fetch with includeSubIssues=true.
    // statsIssues stays scoped to assigned (top-level) issues for statistics.
    // Issues involved in = assigned (assigneeId) ∪ participated (participantId: reporter, comments,
    // mentions). The participant index makes this O(number of participations).
    // (Previously an org-wide scan by activityUserName; now the participant index. Pre-existing
    // issues need backfill-issue-participants to be indexed retroactively.)
    const [byAssignee, byParticipant] = await Promise.all([
      issueStore.searchIssuesPaged({ assigneeId: userId.value, pageSize: 500, page: 1, includeSubIssues: 'true', full: 'true' }),
      issueStore.searchIssuesPaged({ participantId: userId.value, pageSize: 500, page: 1, includeSubIssues: 'true', full: 'true' }),
    ])
    const allAssigned = byAssignee.items as Issue[]
    statsIssues.value = allAssigned

    // populate the pager card (page 0) from the byAssignee result we just fetched,
    // avoiding a separate /search call for assigneeId on mount.
    if (allPage.value === 0) {
      profileIssues.value = allAssigned.slice(0, ALL_PER)
      allIssuesTotal.value = byAssignee.total ?? allAssigned.length
      allIssuesTotalPages.value = Math.max(1, Math.ceil((byAssignee.total ?? allAssigned.length) / ALL_PER))
    }

    // assigned to self + actor is self — deduplicate by issue.id.
    const issuesById = new Map<string, Issue>()
    for (const i of allAssigned) issuesById.set(i.id, i)
    for (const i of (byParticipant.items as Issue[])) issuesById.set(i.id, i)

    const entries: ActivityEntry[] = []
    for (const issue of issuesById.values()) {
      for (const act of issue.activities || []) {
        // comments are handled separately from issue.comments as body previews, so skip 'commented' in activities — prevents duplicates.
        if (act.type === 'commented') continue
        if (act.user === memberName) {
          entries.push({ ...act, kind: 'issue', issueCode: issue.code, issueTitle: issue.title, issueId: issue.id, projectId: issue.projectId })
        }
      }
      for (const comment of issue.comments || []) {
        if (comment.userId === memberId) {
          entries.push({ id: comment.id, type: 'commented', description: comment.content.length > 60 ? comment.content.slice(0, 60) + '...' : comment.content, timestamp: comment.createdAt, user: comment.userName, kind: 'issue', issueCode: issue.code, issueTitle: issue.title, issueId: issue.id, projectId: issue.projectId })
        }
      }
    }
    // merge audit (login/logout/profile-change etc.) events — only when the viewer is self or a master.
    if (canSeeLoginHistory.value) {
      try {
        const path = isMe.value
          ? '/auth/me/audit?limit=200'
          : `/auth/users/${encodeURIComponent(userId.value)}/audit?limit=200`
        const res = await get<{ items: AuditEvent[] }>(path)
        for (const ev of (res.items || [])) {
          if (!AUDIT_TIMELINE_TYPES.has(ev.eventType)) continue
          entries.push({
            id: ev.eventId,
            type: ev.eventType,
            description: AUDIT_EVENT_LABEL.value[ev.eventType] || ev.eventType,
            timestamp: ev.createdAt,
            kind: 'audit',
            ip: ev.ip || null,
            userAgent: ev.userAgent || null,
            before: ev.before || null,
            after: ev.after || null,
          })
        }
      } catch (e) { /* ignore */ }
    }
    entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    profileActivities.value = entries
  } finally {
    activitiesLoading.value = false
  }
}
watch(member, (m) => { if (m) loadActivities() }, { immediate: true })

// ── audit events (login / logout / profile change etc.) ──
// merged into the activity timeline rather than shown as separate cards.
type AuditEvent = { eventId: string; eventType: string; ip?: string | null; userAgent?: string | null; createdAt: string; meta?: any; before?: Record<string, any> | null; after?: Record<string, any> | null }
const canSeeLoginHistory = computed(() => isMe.value || authStore.isMaster)

// audit event types to include in the timeline
const AUDIT_TIMELINE_TYPES = new Set([
  'user.login', 'user.login_failed', 'user.logout', 'user.logout_all',
  'user.profile_update', 'user.password_change', 'user.photo_set', 'user.photo_delete',
  'user.token_create', 'user.token_delete',
  'user.role_change_by_admin', 'user.profile_update_by_admin', 'user.password_reset_by_admin',
  'user.deactivated_by_admin', 'user.approved_by_admin',
])
const AUDIT_EVENT_LABEL = computed<Record<string, string>>(() => ({
  'user.login': t('views.userProfile.auditLog.user.login'),
  'user.login_failed': t('views.userProfile.auditLog.user.login_failed'),
  'user.logout': t('views.userProfile.auditLog.user.logout'),
  'user.logout_all': t('views.userProfile.auditLog.user.logout_all'),
  'user.profile_update': t('views.userProfile.auditLog.user.profile_update'),
  'user.password_change': t('views.userProfile.auditLog.user.password_change'),
  'user.photo_set': t('views.userProfile.auditLog.user.photo_set'),
  'user.photo_delete': t('views.userProfile.auditLog.user.photo_delete'),
  'user.token_create': t('views.userProfile.auditLog.user.token_create'),
  'user.token_delete': t('views.userProfile.auditLog.user.token_delete'),
  'user.role_change_by_admin': t('views.userProfile.auditLog.user.role_change_by_admin'),
  'user.profile_update_by_admin': t('views.userProfile.auditLog.user.profile_update_by_admin'),
  'user.password_reset_by_admin': t('views.userProfile.auditLog.user.password_reset_by_admin'),
  'user.deactivated_by_admin': t('views.userProfile.auditLog.user.deactivated_by_admin'),
  'user.approved_by_admin': t('views.userProfile.auditLog.user.approved_by_admin'),
}))

// rough extraction of browser / OS from User-Agent — short human-readable label.
function parseUserAgent(ua?: string | null): string {
  if (!ua) return ''
  let browser = '?'
  if (/Edg\//i.test(ua)) browser = 'Edge'
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome'
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari'
  else if (/Firefox\//i.test(ua)) browser = 'Firefox'
  else if (/MSIE|Trident\//i.test(ua)) browser = 'IE'
  let os = ''
  if (/Windows NT 10/i.test(ua)) os = 'Windows'
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS'
  else if (/Android/i.test(ua)) os = 'Android'
  else if (/iPhone|iPad|iOS/i.test(ua)) os = 'iOS'
  else if (/Linux/i.test(ua)) os = 'Linux'
  return os ? `${browser} · ${os}` : browser
}

// ── status dropdown (HeaderFilter headless) ──
const menuOpen = ref<string | null>(null)
const menuAnchor = ref<HTMLElement | null>(null)
const statusFilterOptions = computed(() =>
  issueStore.statusOptions.map((s) => ({
    value: s,
    label: statusLabelMap[s] || s,
    color: statusHexMap[s] || '',
  }))
)
const { canEditIssue } = useIssuePermission()
// Status pills only open the menu for issues the user may edit (IST-72).
const canEditRow = (issue: Issue) => !issueStore.readOnly && canEditIssue(issue)
const toggleMenu = (key: string, event: MouseEvent) => {
  if (menuOpen.value === key) { menuOpen.value = null; return }
  menuAnchor.value = event.currentTarget as HTMLElement
  menuOpen.value = key
}
const menuIssueId = computed(() => menuOpen.value ? menuOpen.value.replace(/^(ip|all)-/, '') : '')
const currentMenuStatus = computed(() => {
  const id = menuIssueId.value
  if (!id) return ''
  const it = issueStore.issues.find(i => i.id === id)
  return it?.status || ''
})
const setStatus = (id: string, s: string) => { issueStore.updateIssue(id, { status: s } as any); menuOpen.value = null }

// ── all assigned issues ──
const allAssignedIssues = computed(() => {
  if (!member.value) return []
  const mid = member.value.id
  return profileIssues.value.filter(i => {
    if (i.parentId) return false
    const ids = (i.assigneeIds && i.assigneeIds.length) ? i.assigneeIds : (i.assigneeId ? [i.assigneeId] : [])
    return ids.includes(mid)
  })
})

// ── pagination ──
const IP_PER = 5
const ipPage = ref(0)
const ipSlice = computed(() => inProgress.value.slice(ipPage.value * IP_PER, (ipPage.value + 1) * IP_PER))
const allSlice = computed(() => allAssignedIssues.value)
const ipPages = computed(() => Math.max(1, Math.ceil(inProgress.value.length / IP_PER)))
const allIssuePages = computed(() => allIssuesTotalPages.value)

const activityPage = ref(0)
const activityPageDir = ref<'prev' | 'next' | null>(null)
const goActivityPage = (dir: 'prev' | 'next') => {
  activityPageDir.value = dir
  activityPage.value += dir === 'next' ? 1 : -1
  activityPageDir.value = null
}
const ACT_PER = 15
const pagedActivities = computed(() => profileActivities.value.slice(activityPage.value * ACT_PER, (activityPage.value + 1) * ACT_PER))
const activityPages = computed(() => Math.max(1, Math.ceil(profileActivities.value.length / ACT_PER)))

const selectedIssue = ref<Issue | null>(null)
// Page view mode navigates to the dedicated page; otherwise the usual modal.
const openIssue = useOpenIssue((i) => { selectedIssue.value = i })

const formatRelative = (ts: string) => {
  const diff = Math.floor((Date.now() - new Date(ts).getTime()) / 1000)
  if (diff < 60) return t('time.justNow')
  if (diff < 3600) return t('time.minutesAgo', { n: Math.floor(diff / 60) })
  if (diff < 86400) return t('time.hoursAgo', { n: Math.floor(diff / 3600) })
  if (diff < 604800) return t('time.daysAgo', { n: Math.floor(diff / 86400) })
  return formatDate(ts, { year: 'numeric', month: 'short', day: 'numeric' })
}
// Clicking the relative time toggles it to the absolute timestamp.
const expandedTimes = ref<Set<string>>(new Set())
const toggleTime = (id: string) => {
  const s = new Set(expandedTimes.value)
  s.has(id) ? s.delete(id) : s.add(id)
  expandedTimes.value = s
}
const fullTime = (ts: string) => formatDate(ts, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const actTypeIcon: Record<string, string> = {
  created: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/>',
  status_changed: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 014-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 01-4 4H3"/>',
  assigned: '<path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" y1="8" x2="19" y2="14"/><line x1="22" y1="11" x2="16" y2="11"/>',
  commented: '<path d="M21 11.5a8.38 8.38 0 01-.9 3.8 8.5 8.5 0 01-7.6 4.7 8.38 8.38 0 01-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 01-.9-3.8 8.5 8.5 0 014.7-7.6 8.38 8.38 0 013.8-.9h.5a8.48 8.48 0 018 8v.5z"/>',
  release_linked: '<line x1="16.5" y1="9.4" x2="7.5" y2="4.21"/><path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/>',
  updated: '<path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/>',
  // sub-issue add/remove — git-branch motif + positive/negative markers
  sub_issue_added: '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 01-9 9"/><line x1="18" y1="13" x2="18" y2="19"/><line x1="15" y1="16" x2="21" y2="16"/>',
  sub_issue_removed: '<line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 01-9 9"/><line x1="15" y1="16" x2="21" y2="16"/>',
  // audit events — login/logout/profile/token/admin actions
  'user.login': '<path d="M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/>',
  'user.login_failed': '<circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/>',
  'user.logout': '<path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  'user.logout_all': '<path d="M18.36 6.64a9 9 0 11-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>',
  'user.profile_update': '<path d="M20 14.66V20a2 2 0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2h5.34"/><polygon points="18 2 22 6 12 16 8 16 8 12 18 2"/>',
  'user.password_change': '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>',
  'user.photo_set': '<rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>',
  'user.photo_delete': '<path d="M21 15.5V19a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/><line x1="3" y1="21" x2="21" y2="3"/>',
  'user.token_create': '<circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6"/><line x1="15.5" y1="7.5" x2="19" y2="11"/>',
  'user.token_delete': '<circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6"/><line x1="15.5" y1="7.5" x2="19" y2="11"/><line x1="3" y1="3" x2="21" y2="21"/>',
  'user.role_change_by_admin': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 11 11 13 15 9"/>',
  'user.profile_update_by_admin': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><line x1="9" y1="10" x2="15" y2="10"/><line x1="9" y1="13" x2="13" y2="13"/>',
  'user.password_reset_by_admin': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><circle cx="12" cy="11" r="2"/><line x1="12" y1="13" x2="12" y2="16"/>',
  'user.deactivated_by_admin': '<path d="M16 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="22" y1="11" x2="16" y2="17"/><line x1="16" y1="11" x2="22" y2="17"/>',
  'user.approved_by_admin': '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><polyline points="9 12 11 14 15 10"/>',
}


// renders before→after diff for profile_update audit events. Only fields that actually changed.
function fmtVal(v: any): string {
  if (v === null || v === undefined || v === '') return '—'
  if (typeof v === 'string') return v
  return JSON.stringify(v)
}
function auditDiffEntries(act: ActivityEntry): Array<{ field: string; old: string; new: string }> {
  const before = act.before || {}
  const after = act.after || {}
  const keys = new Set<string>([...Object.keys(before), ...Object.keys(after)])
  const out: Array<{ field: string; old: string; new: string }> = []
  for (const k of keys) {
    const o = before[k]
    const n = after[k]
    if (JSON.stringify(o) === JSON.stringify(n)) continue
    out.push({ field: k, old: fmtVal(o), new: fmtVal(n) })
  }
  return out
}
</script>

<template>
  <div v-if="!member" class="up-not-found">
    <p>{{ t('views.userProfile.notFound') }}</p>
    <button class="up-back-btn" @click="router.back()">{{ t('views.userProfile.back') }}</button>
  </div>

  <div v-else class="up-page">
    <!-- back navigation at top -->
    <div class="up-topbar">
      <button class="up-back" @click="router.back()">
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('chevron-left')"></svg>
        {{ t('views.userProfile.back') }}
      </button>
    </div>

    <div class="up-split">
      <!-- ===== left: user detail ===== -->
      <div class="up-left">
        <!-- profile card -->
        <div class="up-profile-card">
          <div class="up-avatar-wrap">
            <div class="up-avatar" :class="{ editable: isMe, 'has-photo': !!member.photoUrl }" :style="{ background: member.color, boxShadow: issueStore.getTeamColor(member.teamId) ? `0 0 0 3px ${issueStore.getTeamColor(member.teamId)}` : 'none' }" @click.stop="openAvatarMenu">
              <img v-if="member.photoUrl" :src="member.photoUrl" :alt="member.name" class="up-avatar-img" />
              <template v-else>{{ member.name.charAt(0) }}</template>
            </div>
            <span v-if="isMe" class="up-avatar-edit" @click.stop="openAvatarMenu">
              <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('edit')"></svg>
            </span>
            <input v-if="isMe" ref="colorInput" type="color" :value="member.color" class="up-color-picker" @change="changeColor($event)" />
            <input v-if="isMe" ref="photoInput" type="file" accept="image/*" class="up-photo-input" @change="onPhotoPicked($event)" />
            <div v-if="isMe && avatarMenuOpen" class="up-avatar-menu" @click.stop>
              <button type="button" @click="triggerPhotoPick" :disabled="photoUploading">{{ photoUploading ? t('views.userProfile.photo.uploading') : t('views.userProfile.photo.upload') }}</button>
              <button type="button" @click="triggerColorPick">{{ t('views.userProfile.color.change') }}</button>
              <button v-if="member.photoUrl" type="button" class="up-avatar-menu-danger" @click="removePhoto" :disabled="photoUploading">{{ t('views.userProfile.photo.delete') }}</button>
            </div>
            <div v-if="photoError" class="up-photo-error">{{ photoError }}</div>
          </div>
          <div class="up-profile-info">
            <h2 class="up-name">{{ member.name }}</h2>
            <span class="up-email">{{ member.id }}</span>
            <div class="up-meta">
              <span class="up-role-badge" :class="member.userRole">{{ t('auth.roles.' + (member.userRole || 'user')) }}</span>
              <span v-if="teamName" class="up-team-badge">{{ teamName }}</span>
              <span class="up-status-badge" :class="member.active !== false ? 'active' : 'inactive'">{{ member.active !== false ? t('views.userManage.active') : t('views.userManage.inactive') }}</span>
            </div>
          </div>
          <div v-if="isMe" class="up-action-col">
            <label class="up-pw-btn up-locale-btn" :title="t('views.userProfile.locale.label')">
              <LangIcon :size="14" />
              <select :value="currentLocale" @change="onLocaleChange" :disabled="localeSaving" class="up-locale-select">
                <option value="ko">{{ t('views.userProfile.locale.ko') }}</option>
                <option value="en">{{ t('views.userProfile.locale.en') }}</option>
                <option value="ja">{{ t('views.userProfile.locale.ja') }}</option>
              </select>
            </label>
            <div class="up-action-row">
              <button class="up-pw-btn up-icon-btn" :class="{ active: showSettingsForm }" @click="showSettingsForm = !showSettingsForm; showTokenForm = false" :title="t('common.settings')">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="navIcon('settings')"></svg>
              </button>
              <button class="up-pw-btn up-icon-btn" :class="{ active: showTokenForm }" @click="showTokenForm = !showTokenForm; showSettingsForm = false" :title="t('views.userProfile.token.title') + ' (' + tokens.length + ')'">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('key')"></svg>
              </button>
              <button v-if="!isStandalone" class="up-pw-btn up-icon-btn up-logout-btn" @click="doLogout" :title="t('auth.actions.logout')">
                <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('logout')"></svg>
              </button>
            </div>
          </div>
        </div>

        <!-- settings (password + notifications + initial screen) -->
        <div v-if="isMe && showSettingsForm" class="up-card up-settings-card">
          <div class="up-card-title">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('settings')"></svg>
            {{ t('app.settings') }}
          </div>

          <div v-if="orgStore.activeOrgId" class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('user-management')"></svg>{{ t('views.userProfile.orgProfile.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.orgProfile.help', { org: orgStore.activeOrgName || '' }) }}</p>
            <form class="up-settings-form" @submit.prevent="saveOrgProfile">
              <input v-model="orgpName" type="text" maxlength="80" class="up-pw-field" :placeholder="t('views.userProfile.orgProfile.namePlaceholder')" />
              <div v-if="orgpError" class="up-pw-error">{{ orgpError }}</div>
              <div class="up-pw-actions">
                <button type="submit" class="btn btn-primary" :disabled="orgpSaving">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('save')"></svg>
                  {{ orgpSaving ? t('common.loading') : t('common.save') }}
                </button>
                <span v-if="orgpSaved" class="up-webhook-saved">{{ t('views.userProfile.orgProfile.saved') }}</span>
              </div>
            </form>
          </div>

          <div v-if="!isStandalone" class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('key')"></svg>{{ t('views.userProfile.password.change') }}</div>
            <form @submit.prevent="changePw" class="up-settings-form">
              <input v-model="pwCurrent" type="password" :placeholder="t('views.userProfile.password.current')" required class="up-pw-field" />
              <input v-model="pwNew" type="password" :placeholder="t('auth.password.rule')" required minlength="8" class="up-pw-field" />
              <input v-model="pwConfirm" type="password" :placeholder="t('views.userProfile.password.confirm')" required class="up-pw-field" />
              <div v-if="pwError" class="up-pw-error">{{ pwError }}</div>
              <div v-if="pwSuccess" class="up-pw-success">{{ pwSuccess }}</div>
              <div class="up-pw-actions">
                <button type="submit" class="btn btn-primary" :disabled="pwLoading">{{ pwLoading ? t('views.userProfile.password.submitting') : t('views.userProfile.password.submit') }}</button>
                <button type="button" class="btn btn-text" @click="closePwForm">{{ t('common.cancel') }}</button>
              </div>
            </form>
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('door')"></svg>{{ t('views.userProfile.initialRoute.title') }}</div>
            <select v-model="initialRouteValue" @change="saveInitialRoute" class="up-initial-route-select">
              <option v-for="opt in initialRouteOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
            </select>
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('edit')"></svg>{{ t('views.userProfile.issueView.title') }}</div>
            <select :value="issueViewStore.mode" @change="onIssueViewChange" class="up-initial-route-select">
              <option value="auto">{{ t('views.userProfile.issueView.auto') }}</option>
              <option value="modal">{{ t('views.userProfile.issueView.modal') }}</option>
              <option value="page">{{ t('views.userProfile.issueView.page') }}</option>
            </select>
            <p class="up-token-help">{{ t('views.userProfile.issueView.autoHelp') }}</p>
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('envelope-open')"></svg>{{ t('views.userProfile.inboxAutoOpen.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.inboxAutoOpen.help') }}</p>
            <label class="up-switch">
              <input type="checkbox" :checked="inboxAutoOpenEnabled" @change="toggleInboxAutoOpen" />
              <span class="up-switch-track"></span>
              <span class="up-switch-text">{{ inboxAutoOpenEnabled ? t('views.userProfile.inboxAutoOpen.enabled') : t('views.userProfile.inboxAutoOpen.disabled') }}</span>
            </label>
          </div>

          <div v-if="isDesktopApp" class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('link')"></svg>{{ t('views.userProfile.internalBrowser.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.internalBrowser.help') }}</p>
            <label class="up-switch">
              <input type="checkbox" :checked="openLinksInternally" @change="toggleOpenLinksInternally" />
              <span class="up-switch-track"></span>
              <span class="up-switch-text">{{ openLinksInternally ? t('views.userProfile.internalBrowser.enabled') : t('views.userProfile.internalBrowser.disabled') }}</span>
            </label>
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('theme-light')"></svg>{{ t('views.userProfile.theme.title') }}</div>
            <ThemeSettings />
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('calendar')"></svg>{{ t('views.userProfile.workSchedule.title') }}</div>
            <WorkScheduleSettings ref="workScheduleRef" />
            <div class="up-pw-actions mt-3">
              <button type="button" class="btn btn-primary" :disabled="!workScheduleRef?.dirty || workScheduleRef?.saving" @click="workScheduleRef?.save()">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('save')"></svg>
                {{ workScheduleRef?.saving ? t('views.userProfile.workSchedule.saving') : t('common.save') }}
              </button>
              <span v-if="workScheduleRef?.dirty && !workScheduleRef?.saving" class="text-xs text-warning">{{ t('views.userProfile.workSchedule.unsaved') }}</span>
              <span v-else-if="workScheduleRef?.justSaved" class="up-webhook-saved">{{ t('views.userProfile.workSchedule.saved') }}</span>
            </div>
          </div>
        </div>

        <!-- notification settings (personal webhook/Slack/email + event filter) -->
        <div v-if="isMe && showSettingsForm" class="up-card up-settings-card">
          <div class="up-card-title">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('bell')"></svg>
            {{ t('views.userProfile.notifySettings.title') }}
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('link')"></svg>{{ t('views.userProfile.webhook.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.webhook.help') }}</p>
            <form class="up-settings-form" @submit.prevent="saveWebhook">
              <input v-model="webhookUrlInput" type="url" class="up-pw-field" :placeholder="t('views.userProfile.webhook.placeholder')" autocomplete="off" />
              <div v-if="webhookError" class="up-pw-error">{{ webhookError }}</div>
              <div class="up-pw-actions">
                <button type="submit" class="btn btn-primary" :disabled="webhookSaving">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('save')"></svg>
                  {{ webhookSaving ? t('views.userProfile.webhook.saving') : t('common.save') }}
                </button>
                <span v-if="webhookSaved" class="up-webhook-saved">{{ t('views.userProfile.webhook.saved') }}</span>
              </div>
            </form>
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('bell')"></svg>{{ t('views.userProfile.chatto.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.chatto.help') }}</p>
            <form class="up-settings-form" @submit.prevent="saveChatto">
              <input v-model="chattoServerUrlInput" type="url" class="up-pw-field" :placeholder="t('views.userProfile.chatto.serverUrlPlaceholder')" autocomplete="off" />
              <input v-model="chattoTokenInput" type="password" class="up-pw-field" :placeholder="chattoTokenSet ? t('views.userProfile.chatto.tokenSetPlaceholder') : t('views.userProfile.chatto.tokenPlaceholder')" autocomplete="off" />
              <input v-model="chattoRoomIdInput" type="text" class="up-pw-field" :placeholder="t('views.userProfile.chatto.roomIdPlaceholder')" autocomplete="off" />
              <label class="up-slack-toggle">
                <input type="checkbox" v-model="chattoNotifyEnabled" :disabled="chattoSaving" />
                <span>{{ chattoNotifyEnabled ? t('views.userProfile.chatto.enabled') : t('views.userProfile.chatto.disabled') }}</span>
              </label>
              <div v-if="chattoError" class="up-pw-error">{{ chattoError }}</div>
              <div class="up-pw-actions">
                <button type="submit" class="btn btn-primary" :disabled="chattoSaving">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('save')"></svg>
                  {{ chattoSaving ? t('views.userProfile.webhook.saving') : t('common.save') }}
                </button>
                <span v-if="chattoSaved" class="up-webhook-saved">{{ t('views.userProfile.webhook.saved') }}</span>
              </div>
            </form>
          </div>

          <div v-if="slackConnected" class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('bell')"></svg>{{ t('views.userProfile.slackNotify.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.slackNotify.help') }}</p>
            <label class="up-slack-toggle">
              <input type="checkbox" :checked="slackNotifyEnabled" :disabled="slackSaving" @change="toggleSlackNotify" />
              <span>{{ slackNotifyEnabled ? t('views.userProfile.slackNotify.enabled') : t('views.userProfile.slackNotify.disabled') }}</span>
            </label>
          </div>

          <div v-if="!isStandalone" class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('send')"></svg>{{ t('views.userProfile.emailNotify.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.emailNotify.help') }}</p>
            <label class="up-switch">
              <input type="checkbox" :checked="emailNotifyEnabled" :disabled="emailSaving" @change="toggleEmailNotify" />
              <span class="up-switch-track"></span>
              <span class="up-switch-text">{{ emailNotifyEnabled ? t('views.userProfile.emailNotify.enabled') : t('views.userProfile.emailNotify.disabled') }}</span>
            </label>
          </div>

          <div class="up-settings-section">
            <div class="up-settings-section-title section-title"><svg class="up-section-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('list-checks')"></svg>{{ t('views.userProfile.notifyEvents.title') }}</div>
            <p class="up-token-help">{{ t('views.userProfile.notifyEvents.help') }}</p>
            <div class="up-notify-events">
              <label v-for="key in visibleNotifyEventKeys" :key="key" class="up-notify-event-item">
                <input
                  type="checkbox"
                  :checked="notifyEventsSelected.includes(key)"
                  :disabled="notifyEventsSaving"
                  @change="toggleNotifyEvent(key)"
                />
                <span>{{ t(`views.userProfile.notifyEvents.${key}`) }}</span>
              </label>
            </div>
          </div>
        </div>


        <!-- API tokens (self only, toggle) -->
        <div v-if="isMe && showTokenForm" class="up-card up-token-card">
          <div class="up-card-title">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('key')"></svg>
            {{ t('views.userProfile.token.title') }}
            <span class="card-count">{{ tokens.length }}</span>
            <button type="button" class="up-token-docs-link up-token-mcp-btn" @click="copyMcpUrl" :title="mcpUrl">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('copy')"></svg>
              {{ mcpCopyDone ? t('views.userProfile.token.mcpCopied') : t('views.userProfile.token.mcpCopy') }}
            </button>
            <button type="button" class="up-token-docs-link up-token-guide-btn" :aria-expanded="showConnectGuide" @click="showConnectGuide = !showConnectGuide">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('info')"></svg>
              {{ t('agentConnect.title') }}
            </button>
            <a :href="apiDocsUrl" target="_blank" rel="noopener" class="up-token-docs-link">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('file-text')"></svg>
              API Docs
            </a>
          </div>
          <p class="up-token-help">{{ t('views.userProfile.token.help') }}</p>

          <div v-if="tokenCreated" class="up-token-created">
            <div class="up-token-created-title">{{ t('views.userProfile.token.createdNotice') }}</div>
            <div class="up-token-created-row">
              <code class="up-token-value">{{ tokenCreated.token }}</code>
              <button class="btn btn-ghost" @click="copyCreatedToken">{{ tokenCopyDone ? t('views.userProfile.token.copied') : t('views.userProfile.token.copy') }}</button>
              <button class="btn btn-text" @click="dismissCreatedToken">{{ t('views.userProfile.token.dismiss') }}</button>
            </div>
          </div>

          <!-- How to connect with a token or over OAuth. Sits below a new token so the token stays
               the first thing seen, and opens by itself when one is created. -->
          <AgentConnectGuide v-if="showConnectGuide" variant="full" hide-title class="up-token-guide" />

          <form class="up-token-form" @submit.prevent="createToken">
            <input v-model="tokenNewName" class="up-pw-field" :placeholder="t('views.userProfile.token.namePlaceholder')" />
            <div class="up-token-expire-row">
              <label class="up-token-radio"><input type="radio" v-model="tokenExpireMode" value="never" />{{ t('views.userProfile.token.expire.never') }}</label>
              <label class="up-token-radio"><input type="radio" v-model="tokenExpireMode" value="30d" />{{ t('views.userProfile.token.expire.days30') }}</label>
              <label class="up-token-radio"><input type="radio" v-model="tokenExpireMode" value="90d" />{{ t('views.userProfile.token.expire.days90') }}</label>
              <label class="up-token-radio"><input type="radio" v-model="tokenExpireMode" value="1y" />{{ t('views.userProfile.token.expire.year1') }}</label>
              <label class="up-token-radio"><input type="radio" v-model="tokenExpireMode" value="custom" />{{ t('views.userProfile.token.expire.custom') }}</label>
            </div>
            <DateField v-if="tokenExpireMode === 'custom'" v-model="tokenCustomDate" compact />
            <div class="up-token-scopes">
              <span class="up-token-scopes-label">{{ t('views.userProfile.token.scopesLabel') }}</span>
              <div class="up-token-scope-row">
                <button
                  v-for="s in scopeCatalog"
                  :key="s"
                  type="button"
                  class="up-token-scope"
                  :class="{ active: tokenNewScopes.includes(s) }"
                  :title="scopeHint(s)"
                  @click="toggleTokenScope(s)"
                >{{ scopeName(s) }}</button>
              </div>
              <small class="up-token-scopes-help">{{ t('views.userProfile.token.scopesHelp') }}</small>
            </div>
            <div v-if="tokensError" class="up-pw-error">{{ tokensError }}</div>
            <div class="up-pw-actions">
              <button type="submit" class="btn btn-primary" :disabled="tokenCreating">{{ tokenCreating ? t('views.userProfile.token.creating') : t('views.userProfile.token.create') }}</button>
            </div>
          </form>

          <!-- Always rendered, and the spinner only toggles visibility, so loading never shifts the list. -->
          <div class="up-token-toolbar">
            <label v-if="tokenSelectMode" class="up-token-radio">
              <input type="checkbox" :checked="allTokensSelected" :disabled="tokensBulkDeleting" @change="toggleAllTokensSelected" />
              {{ t('views.userProfile.token.selectAll') }}
            </label>
            <span class="btn-spin up-token-spin" :class="{ invisible: !(tokensLoading || tokensBulkDeleting) }" aria-hidden="true"></span>
            <template v-if="tokenSelectMode">
              <button type="button" class="btn btn-danger btn-sm" :disabled="!selectedTokenIds.length || tokensBulkDeleting" @click="bulkDeleteTokens([...selectedTokenIds], 'views.userProfile.token.deleteSelectedConfirm')">
                {{ t('views.userProfile.token.deleteSelected', { count: selectedTokenIds.length }) }}
              </button>
              <button type="button" class="btn btn-text btn-sm" :disabled="tokensBulkDeleting" @click="setTokenSelectMode(false)">{{ t('common.cancel') }}</button>
            </template>
            <template v-else>
              <button type="button" class="btn btn-ghost btn-sm" :disabled="!tokens.length" @click="setTokenSelectMode(true)">{{ t('common.select') }}</button>
              <button type="button" class="btn btn-ghost btn-sm" :disabled="!expiredTokenIds.length || tokensBulkDeleting" @click="bulkDeleteTokens(expiredTokenIds, 'views.userProfile.token.purgeExpiredConfirm')">
                {{ t('views.userProfile.token.purgeExpired', { count: expiredTokenIds.length }) }}
              </button>
            </template>
          </div>
          <div v-if="!tokensLoading && !tokens.length" class="ui-empty up-empty">{{ t('views.userProfile.token.empty') }}</div>
          <div v-for="tk in tokens" :key="tk.id" class="up-token-row">
            <input v-if="tokenSelectMode" type="checkbox" class="shrink-0" :checked="selectedTokenIds.includes(tk.id)" :disabled="tokensBulkDeleting" @change="toggleTokenSelected(tk.id)" />
            <div class="up-token-info">
              <div class="up-token-name">
                {{ tk.name || t('views.userProfile.token.unnamed') }}
                <span v-if="tk.grantType === 'device_code'" class="up-token-grant">
                  {{ t('views.userProfile.token.grantedTo', { client: tk.clientName || tk.clientId }) }}
                </span>
                <span v-if="tk.relayDeviceId" class="up-token-grant">{{ t('views.userProfile.token.relayBadge') }}</span>
              </div>
              <div class="up-token-meta">
                <code class="up-token-prefix">{{ tk.prefix }}...</code>
                <span v-if="tk.consentedAt">{{ t('views.userProfile.token.consented') }}: {{ fmtTokenDate(tk.consentedAt) }}</span>
                <span>{{ t('views.userProfile.token.created') }}: {{ fmtTokenDate(tk.createdAt) }}</span>
                <span :class="{ 'up-token-expired': isExpired(tk.expiresAt) }">
                  {{ t('views.userProfile.token.expires') }}: {{ tk.expiresAt ? fmtTokenDate(tk.expiresAt) + (isExpired(tk.expiresAt) ? ' ' + t('views.userProfile.token.expired') : '') : t('views.userProfile.token.neverExpires') }}
                </span>
                <span v-if="tk.lastUsedAt">{{ t('views.userProfile.token.lastUsed') }}: {{ fmtTokenDate(tk.lastUsedAt) }}</span>
              </div>
              <div v-if="tokenEditId !== tk.id && tk.scopes?.length" class="up-token-scope-row">
                <span v-for="s in tk.scopes" :key="s" class="up-token-scope-chip" :title="scopeHint(s)">{{ scopeName(s) }}</span>
              </div>
              <div v-else-if="tokenEditId === tk.id" class="up-token-scopes">
                <div class="up-token-scope-row">
                  <button
                    v-for="s in scopeCatalog"
                    :key="s"
                    type="button"
                    class="up-token-scope"
                    :class="{ active: tokenEditScopes.includes(s) }"
                    :disabled="!canSelectEditScope(tk, s)"
                    :title="canSelectEditScope(tk, s) ? scopeHint(s) : t('views.userProfile.token.consentBound')"
                    @click="toggleEditScope(s)"
                  >{{ scopeName(s) }}</button>
                </div>
                <small v-if="tk.grantType" class="up-token-scopes-help">{{ t('views.userProfile.token.consentBound') }}</small>
                <div class="up-token-edit-actions">
                  <button type="button" class="btn btn-text btn-sm" :disabled="tokenEditSaving" @click="cancelEditScopes()">{{ t('common.cancel') }}</button>
                  <button type="button" class="btn btn-primary btn-sm" :disabled="tokenEditSaving || !tokenEditScopes.length" @click="saveEditScopes(tk)">
                    <span v-if="tokenEditSaving" class="btn-spin"></span>
                    {{ t('common.save') }}
                  </button>
                </div>
              </div>
            </div>
            <template v-if="tokenEditId !== tk.id">
              <button type="button" class="btn btn-ghost btn-sm shrink-0" @click="startEditScopes(tk)">{{ t('views.userProfile.token.editScopes') }}</button>
              <button type="button" class="btn btn-danger btn-sm shrink-0" @click="deleteToken(tk)">{{ t('views.userProfile.token.revoke') }}</button>
            </template>
          </div>
        </div>


        <!-- statistics -->
        <div v-if="issueStore.loading && totalIssues === 0" class="up-stats">
          <div v-for="i in 5" :key="`sk-up-stat-${i}`" class="up-stat-card" style="display:flex; flex-direction:column; align-items:center; gap:6px;">
            <Skeleton width="40" height="22" />
            <Skeleton width="60%" height="12" />
          </div>
        </div>
        <div v-else class="up-stats">
          <div class="up-stat-card up-stat-clickable" @click="goToIssues()">
            <span class="up-stat-num">{{ totalIssues }}</span>
            <span class="up-stat-label-row">
              <svg class="up-stat-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('issues')"></svg>
              <span class="up-stat-label">{{ t('views.userProfile.stats.total') }}</span>
            </span>
          </div>
          <div class="up-stat-card up-stat-clickable" @click="goToIssues({ due: '1' })">
            <span class="up-stat-num up-stat-due-num">
              <span class="up-stat-due-soon">{{ soonCount }}</span>
              <span class="up-stat-due-sep">/</span>
              <span class="up-stat-due-over">{{ overdueCount }}</span>
            </span>
            <span class="up-stat-label-row">
              <svg class="up-stat-icon due" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('calendar')"></svg>
              <span class="up-stat-label">{{ t('common.due') }}</span>
            </span>
          </div>
          <div class="up-stat-card up-stat-clickable" @click="goToIssues({ statusCat: 'todo' })">
            <span class="up-stat-num todo">{{ todoCount }}</span>
            <span class="up-stat-label-row">
              <svg class="up-stat-icon todo" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('list')"></svg>
              <span class="up-stat-label">{{ t('views.userProfile.stats.todo') }}</span>
            </span>
          </div>
          <div class="up-stat-card up-stat-clickable" @click="goToIssues({ statusCat: 'doing' })">
            <span class="up-stat-num ip">{{ categoryCounts.get('doing') ?? 0 }}</span>
            <span class="up-stat-label-row">
              <svg class="up-stat-icon ip" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('my-in-progress')"></svg>
              <span class="up-stat-label">{{ t('views.userProfile.stats.doing') }}</span>
            </span>
          </div>
          <div class="up-stat-card up-stat-clickable" @click="goToIssues({ statusDetail: 'done' })">
            <span class="up-stat-num done">{{ doneCount }}</span>
            <span class="up-stat-label-row">
              <svg class="up-stat-icon done" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('list-checks')"></svg>
              <span class="up-stat-label">{{ t('views.userProfile.stats.done') }}</span>
            </span>
          </div>
          <div class="up-stat-card up-stat-clickable" @click="goToIssues({ statusDetail: 'blocked' })">
            <span class="up-stat-num blocked">{{ blockedCount }}</span>
            <span class="up-stat-label-row">
              <svg class="up-stat-icon blocked" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('octagon-alert')"></svg>
              <span class="up-stat-label">{{ t('views.userProfile.stats.blocked') }}</span>
            </span>
          </div>
        </div>

        <!-- status bar -->
        <div class="up-card" :class="{ 'sec-collapsed': isSecCollapsed('distribution') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('distribution')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('pie-chart')"></svg>
            {{ t('views.userProfile.stats.distribution') }}
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <div class="up-bar">
            <div v-for="s in issueStore.statusOptions" :key="s" v-show="statusCounts.get(s)" class="up-bar-seg" :style="{ flex: statusCounts.get(s), background: statusHexMap[s] || '#8490a5' }" :title="t('views.userProfile.stats.categoryCount', { cat: statusLabelMap[s] || s, n: statusCounts.get(s) })"></div>
          </div>
          <div class="up-legend">
            <template v-for="s in issueStore.statusOptions" :key="s">
              <span v-if="statusCounts.get(s)" class="up-legend-chip up-legend-chip-clickable" @click="goToIssues({ statusDetail: s })">
                <span class="up-legend-dot" :style="{ background: statusHexMap[s] || '#8490a5' }"></span>
                {{ statusLabelMap[s] || s }}
                <strong>{{ statusCounts.get(s) }}</strong>
              </span>
            </template>
          </div>
        </div>

        <!-- member projects -->
        <div class="up-card" :class="{ 'sec-collapsed': isSecCollapsed('projects') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('projects')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('folder')"></svg>
            {{ t('views.userProfile.stats.assignedProjects') }}
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <div v-if="profileLoading">
            <div v-for="i in 2" :key="`sk-proj-${i}`" class="up-project-row" style="gap: 12px;">
              <Skeleton width="10" height="10" radius="var(--radius-sm)" />
              <Skeleton width="100px" height="14" />
              <Skeleton width="40px" height="12" style="margin-left: auto;" />
              <Skeleton width="120px" height="20" radius="var(--radius-full)" />
            </div>
          </div>
          <div v-else-if="!memberProjects.length" class="ui-empty up-empty">{{ t('views.userProfile.stats.noAssignedProjects') }}</div>
          <div v-else v-for="p in memberProjects" :key="p.id" class="up-project-row up-project-row-click" @click="router.push({ path: '/issues', query: { project: p.id, assignee: member.id } })">
            <span class="up-proj-dot" :style="{ background: p.color }"></span>
            <span class="up-proj-name">{{ p.name }}</span>
            <span class="up-proj-prefix">{{ p.prefix }}</span>
            <span class="up-proj-cats">
              <template v-for="cat in ['todo', 'doing', 'done']" :key="cat">
                <span v-if="projectCategoryCounts(p.id)[cat]" class="pill pill-sm" :class="categoryTone(cat)" @click.stop="goToIssues({ project: p.id, statusCat: cat })">{{ projectCategoryCounts(p.id)[cat] }} {{ catLabel(cat) }}</span>
              </template>
            </span>
          </div>
        </div>

        <!-- in-progress issues -->
        <div class="up-card" :class="{ 'sec-collapsed': isSecCollapsed('inProgress') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('inProgress')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('my-in-progress')"></svg>
            {{ t('views.userProfile.inProgress.title') }} <span class="card-count">{{ inProgress.length }}</span>
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <template v-if="profileLoading || issueStore.loading">
            <div v-for="i in 3" :key="`sk-up-ip-${i}`" class="up-issue-row" style="display:flex; align-items:center; gap:8px;">
              <Skeleton width="48" height="14" />
              <Skeleton width="40%" height="14" />
              <Skeleton width="50" height="20" radius="var(--radius-full)" style="margin-left:auto;" />
              <Skeleton width="60" height="20" radius="var(--radius-full)" />
            </div>
          </template>
          <div v-else-if="!inProgress.length" class="ui-empty up-empty">{{ t('views.userProfile.inProgress.empty') }}</div>
          <div v-for="issue in ipSlice" :key="issue.id" class="up-issue-row">
            <span class="up-issue-title" @click="openIssue(issue)">{{ issue.title }}</span>
            <span class="up-issue-code" @click="openIssue(issue)">{{ issue.code }}</span>
            <span class="pill pill-sm prio-pill" :class="priorityToneMap[issue.priority]"><span class="prio-icon" v-html="priorityIcon(issue.priority)"></span>{{ priorityLabelMap[issue.priority] }}</span>
            <div class="up-issue-status" @click.stop>
              <button class="pill" :class="statusToneMap[issue.status]" @click="canEditRow(issue) && toggleMenu('ip-' + issue.id, $event)"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }} <svg v-if="canEditRow(issue)" class="pill-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg></button>
            </div>
            <span class="up-issue-due">{{ getDueText(issue.endDate) }}</span>
          </div>
          <div v-if="ipPages > 1" class="up-mini-pager">
            <button :disabled="ipPage <= 0" @click="ipPage--">&lsaquo;</button>
            <span>{{ ipPage + 1 }} / {{ ipPages }}</span>
            <button :disabled="ipPage >= ipPages - 1" @click="ipPage++">&rsaquo;</button>
          </div>
        </div>

        <!-- all assigned issues -->
        <div class="up-card" :class="{ 'sec-collapsed': isSecCollapsed('allAssigned') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('allAssigned')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('issues')"></svg>
            {{ t('views.userProfile.allAssigned.title') }} <span class="card-count">{{ allIssuesTotal }}</span>
            <button type="button" class="up-goto-link" @click="goToIssues()" :title="t('views.userProfile.allAssigned.openInIssues')">→</button>
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <template v-if="profileLoading || issueStore.loading">
            <div v-for="i in 5" :key="`sk-up-all-${i}`" class="up-issue-row" style="display:flex; align-items:center; gap:8px;">
              <Skeleton width="48" height="14" />
              <Skeleton width="50%" height="14" />
              <Skeleton width="50" height="20" radius="var(--radius-full)" style="margin-left:auto;" />
              <Skeleton width="60" height="20" radius="var(--radius-full)" />
            </div>
          </template>
          <div v-else-if="!allAssignedIssues.length" class="ui-empty up-empty">{{ t('views.userProfile.allAssigned.empty') }}</div>
          <div v-for="issue in allSlice" :key="issue.id" class="up-issue-row">
            <span class="up-issue-title" @click="openIssue(issue)">{{ issue.title }}</span>
            <span class="up-issue-code" @click="openIssue(issue)">{{ issue.code }}</span>
            <span class="pill pill-sm prio-pill" :class="priorityToneMap[issue.priority]"><span class="prio-icon" v-html="priorityIcon(issue.priority)"></span>{{ priorityLabelMap[issue.priority] }}</span>
            <div class="up-issue-status" @click.stop>
              <button class="pill" :class="statusToneMap[issue.status]" @click="canEditRow(issue) && toggleMenu('all-' + issue.id, $event)"><svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[issue.status] || '' }" v-html="statusCatIcon(issue.status)"></svg>{{ statusLabelMap[issue.status] }} <svg v-if="canEditRow(issue)" class="pill-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg></button>
            </div>
            <span class="up-issue-date">{{ formatShortDate(issue.startDate) }} - {{ formatShortDate(issue.endDate) }}</span>
          </div>
          <div v-if="allIssuePages > 1" class="up-mini-pager">
            <button :disabled="allPage <= 0 || profileLoading" @click="goPage('prev')">
              <span v-if="pageLoadDir === 'prev'" class="up-pager-spinner"></span>
              <template v-else>&lsaquo;</template>
            </button>
            <span>{{ allPage + 1 }} / {{ allIssuePages }}</span>
            <button :disabled="allPage >= allIssuePages - 1 || profileLoading" @click="goPage('next')">
              <span v-if="pageLoadDir === 'next'" class="up-pager-spinner"></span>
              <template v-else>&rsaquo;</template>
            </button>
          </div>
        </div>

        <!-- authored docs -->
        <div class="up-card" :class="{ 'sec-collapsed': isSecCollapsed('docs') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('docs')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('docs')"></svg>
            {{ t('views.userProfile.docs.title') }} <span class="card-count">{{ authoredDocs.length }}</span>
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <div v-if="docsLoading" class="ui-empty up-empty">{{ t('common.loadingDefault') }}</div>
          <div v-else-if="!authoredDocs.length" class="ui-empty up-empty">{{ t('views.userProfile.docs.empty') }}</div>
          <div v-else v-for="d in docsSlice" :key="d.id" class="up-issue-row">
            <span class="up-issue-title" @click="openDoc(d)">{{ d.title }}</span>
            <span v-if="d.code" class="up-issue-code" @click="openDoc(d)">{{ d.code }}</span>
            <span class="up-issue-date">{{ formatShortDate((d.updatedAt || '').slice(0, 10)) }}</span>
          </div>
          <div v-if="docsPages > 1" class="up-mini-pager">
            <button :disabled="docsPage <= 0" @click="docsPage--">&lsaquo;</button>
            <span>{{ docsPage + 1 }} / {{ docsPages }}</span>
            <button :disabled="docsPage >= docsPages - 1" @click="docsPage++">&rsaquo;</button>
          </div>
        </div>
      </div>

      <!-- ===== right: activity log ===== -->
      <div class="up-right">
        <!-- org invite -->
        <div v-if="isMe && orgStore.memberships.length > 1" class="up-card up-org-switch-card" :class="{ 'sec-collapsed': isSecCollapsed('orgSwitch') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('orgSwitch')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('buildings')"></svg>
            {{ t('views.userProfile.orgSwitch.title') }}
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <p class="up-token-help">{{ t('views.userProfile.orgSwitch.help') }}</p>
          <div class="up-org-switch-list">
            <div
              v-for="m in orgStore.memberships"
              :key="m.orgId"
              class="up-org-switch-item"
              :class="{ active: m.orgId === orgStore.activeOrgId }"
            >
              <button
                type="button"
                class="up-org-switch-main"
                :disabled="m.orgId === orgStore.activeOrgId"
                @click="switchOrg(m)"
              >
                <span class="up-org-switch-avatar" :style="{ backgroundColor: m.avatarUrl ? 'transparent' : (m.avatarColor || orgColorOf(m.orgId)) }">
                  <img v-if="m.avatarUrl" :src="m.avatarUrl" alt="" />
                  <template v-else>{{ ((m.name || m.slug || '?').charAt(0) || '?').toUpperCase() }}</template>
                </span>
                <span class="up-org-switch-text">
                  <span class="up-org-switch-name">{{ m.name || m.slug }}</span>
                  <span class="up-org-switch-slug">{{ m.slug }}</span>
                  <span class="up-org-switch-meta">
                    {{ t('auth.roles.' + (m.userRole || 'user')) }}<template v-if="m.displayName"> · {{ m.displayName }}</template>
                  </span>
                </span>
              </button>
              <div class="up-org-switch-side">
                <button
                  type="button"
                  class="up-org-default-toggle"
                  :class="{ on: orgStore.preferredOrgId === m.orgId }"
                  :title="t('views.userProfile.orgSwitch.setDefault')"
                  @click="toggleDefaultOrg(m.orgId)"
                >
                  <span class="up-org-default-dot"></span>
                  {{ t('views.userProfile.orgSwitch.defaultLabel') }}
                </button>
                <span v-if="m.orgId === orgStore.activeOrgId" class="up-org-switch-current">{{ t('views.userProfile.orgSwitch.current') }}</span>
              </div>
            </div>
          </div>
        </div>

        <div v-if="isMe && orgStore.activeSlug && canInvite && !isStandalone" class="up-card" :class="{ 'sec-collapsed': isSecCollapsed('invite') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('invite')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('send')"></svg>
            {{ t('views.userProfile.invite.title') }}
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <p class="up-token-help">{{ t('views.userProfile.invite.help') }}</p>
          <div class="up-settings-form">
            <label class="up-settings-field-label">{{ t('views.userProfile.invite.linkLabel') }}</label>
            <div class="up-pw-actions">
              <button type="button" class="btn btn-primary" :disabled="generatingLink" @click="createInviteLink">{{ t('views.userProfile.invite.createLink') }}</button>
            </div>
            <div v-if="generatedLink" class="up-invite-link-row">
              <code class="up-token-value">{{ generatedLink }}</code>
              <button type="button" class="btn btn-ghost" @click="copyGeneratedLink">{{ genCopyDone ? t('views.userProfile.invite.copied') : t('views.userProfile.invite.copy') }}</button>
            </div>
            <p v-if="generatedLink" class="up-token-help">{{ t('views.userProfile.invite.linkHint') }}</p>
          </div>
          <form class="up-settings-form" @submit.prevent="sendInvites">
            <textarea v-model="inviteEmails" class="up-pw-field up-invite-textarea" rows="4" :placeholder="t('views.userProfile.invite.emailsPlaceholder')" autocomplete="off"></textarea>
            <div class="up-pw-actions">
              <button type="submit" class="btn btn-primary" :disabled="inviteSending">
                <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('send')"></svg>
                {{ inviteSending ? t('views.userProfile.invite.sending') : t('views.userProfile.invite.send') }}
              </button>
            </div>
          </form>
        </div>

        <!-- my tags -->
        <div class="up-card" :class="{ 'sec-collapsed': isSecCollapsed('tags') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('tags')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('tag')"></svg>
            {{ t('views.userProfile.tags.title') }} <span class="card-count">{{ myTags.length }}</span>
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>
          <div v-if="profileLoading" class="up-tags-wrap">
            <Skeleton v-for="i in 8" :key="`sk-tag-${i}`" :width="`${60 + Math.random() * 40}px`" height="22px" radius="var(--radius-full)" />
          </div>
          <div v-else-if="!myTags.length" class="ui-empty up-empty">{{ t('views.userProfile.tags.empty') }}</div>
          <div v-else class="up-tags-wrap"
          >
            <span v-for="t in myTags" :key="t.name" class="up-tag-pill" @click="goToIssues({ tag: t.name })">{{ t.name }} <em>{{ t.count }}</em></span>
          </div>
        </div>

        <div class="up-card up-activity-card" :class="{ 'sec-collapsed': isSecCollapsed('activity') }">
          <div class="up-card-title sec-head sec-toggle" @click="toggleSec('activity')">
            <svg class="up-card-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('activity')"></svg>
            {{ t('views.userProfile.activity.title') }}
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></div>

          <div v-if="activitiesLoading" class="up-timeline">
            <div v-for="i in 5" :key="`sk-act-${i}`" class="up-tl-item" style="align-items: center;">
              <Skeleton width="24" height="24" shape="circle" />
              <div class="up-tl-body" style="display: flex; flex-direction: column; gap: 4px;">
                <Skeleton width="80%" height="12" />
                <Skeleton width="50%" height="12" />
              </div>
            </div>
          </div>
          <div v-else-if="!profileActivities.length" class="ui-empty up-empty">{{ t('views.userProfile.activity.empty') }}</div>

          <div v-else class="up-timeline">
            <div v-for="act in pagedActivities" :key="act.id" class="up-tl-item">
              <div class="up-tl-icon" :class="act.type">
                <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="12" height="12" v-html="actTypeIcon[act.type] || actTypeIcon.updated"></svg>
              </div>
              <!-- audit events (login / profile change etc.) -->
              <div v-if="act.kind === 'audit'" class="up-tl-body">
                <div class="up-tl-top">
                  <span class="up-tl-issue up-tl-audit">{{ AUDIT_EVENT_LABEL[act.type] || act.type }}</span>
                  <span class="up-tl-time up-tl-time-click" :title="act.timestamp" role="button" @click="toggleTime(act.id)">{{ expandedTimes.has(act.id) ? fullTime(act.timestamp) : formatRelative(act.timestamp) }}</span>
                </div>
                <div v-if="auditDiffEntries(act).length" class="up-tl-audit-diff">
                  <div v-for="d in auditDiffEntries(act)" :key="d.field" class="up-tl-audit-diff-row">
                    <span class="up-tl-audit-diff-field">{{ d.field }}</span>
                    <span class="up-tl-audit-diff-old">{{ d.old }}</span>
                    <span class="up-tl-audit-diff-arrow">→</span>
                    <span class="up-tl-audit-diff-new">{{ d.new }}</span>
                  </div>
                </div>
                <div class="up-tl-desc">
                  <span v-if="act.ip" class="up-tl-meta-ip">{{ act.ip }}</span>
                  <span v-if="act.userAgent" class="up-tl-meta-ua" :title="act.userAgent">{{ parseUserAgent(act.userAgent) }}</span>
                </div>
              </div>
              <!-- issue activity -->
              <div v-else class="up-tl-body">
                <div class="up-tl-top">
                  <span class="up-tl-issue" @click="openIssue(issueStore.getIssueById(act.issueId || '') ?? null)">{{ act.issueCode }}</span>
                  <span class="up-tl-time up-tl-time-click" :title="act.timestamp" role="button" @click="toggleTime(act.id)">{{ expandedTimes.has(act.id) ? fullTime(act.timestamp) : formatRelative(act.timestamp) }}</span>
                </div>
                <div class="up-tl-desc up-tl-desc-actor">
                  <UserAvatar :id="member?.id" :name="act.user || member?.name" :size="16" class="up-tl-actor-ava" />
                  <span>{{ renderActivity(act) }}</span>
                </div>
                <div class="up-tl-issue-title">{{ act.issueTitle }}</div>
              </div>
            </div>
          </div>

          <div v-if="activityPages > 1" class="up-mini-pager">
            <button :disabled="activityPage <= 0 || activitiesLoading" @click="goActivityPage('prev')">
              <span v-if="activityPageDir === 'prev'" class="up-pager-spinner"></span>
              <template v-else>&lsaquo;</template>
            </button>
            <span>{{ activityPage + 1 }} / {{ activityPages }}</span>
            <button :disabled="activityPage >= activityPages - 1 || activitiesLoading" @click="goActivityPage('next')">
              <span v-if="activityPageDir === 'next'" class="up-pager-spinner"></span>
              <template v-else>&rsaquo;</template>
            </button>
          </div>
        </div>

      </div>
    </div>

    <!-- Status change popup — same HeaderFilter component used by the column filter -->
    <HeaderFilter
      headless
      :anchor="menuAnchor"
      :open="!!menuOpen"
      :model-value="currentMenuStatus"
      :options="statusFilterOptions"
      :search-placeholder="t('views.headerFilter.searchPlaceholder')"
      @update:model-value="(v) => setStatus(menuIssueId, v as string)"
      @update:open="(v) => { if (!v) menuOpen = null }"
    >
      <template #item="{ opt }">
        <span
          class="pill"
          :style="(opt.color || statusHexMap[opt.value]) ? { background: (opt.color || statusHexMap[opt.value]) + '18', color: (opt.color || statusHexMap[opt.value]) } : {}"
        >
          <svg class="pill-cat-icon" viewBox="0 0 24 24" :style="{ color: statusHexMap[opt.value] || '' }" v-html="statusCatIcon(opt.value)"></svg>
          {{ opt.label }}
        </span>
      </template>
    </HeaderFilter>

    <IssueDetailModal v-if="selectedIssue" :issue="selectedIssue" @close="selectedIssue = null" @switch-issue="(i) => selectedIssue = i" @filter-tag="(tag) => router.push({ path: '/issues', query: { tag } })" />
  </div>
</template>

<style scoped lang="scss">
.up-page {
  height: 100%;
  overflow-y: auto;
  overflow-x: hidden;
  max-width: 100%;
  container-type: inline-size;
}

.up-not-found {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  gap: var(--space-3);
  color: var(--neutral-500);

  .up-back-btn {
    padding: 6px 16px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    background: none;
    color: var(--neutral-600);
    cursor: pointer;
  }
}

/* ── Top bar ── */
.up-topbar {
  margin-bottom: var(--space-4);
  .up-back {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    background: none;
    font-size: var(--text-sm);
    color: var(--neutral-600);
    cursor: pointer;
    transition: all .1s;
    &:hover {
      background: var(--neutral-50);
      border-color: var(--neutral-300);
    }
  }
}

/* ── Split ── */
.up-split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-5);
  align-items: start;
}

.up-left {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  container-type: inline-size;
  min-width: 0;
}
.up-right {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

/* ── Profile Card ── */
.up-profile-card {
  display: flex;
  align-items: center;
  gap: var(--space-4);
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  padding: var(--space-5);
}
.up-avatar-wrap {
  position: relative;
  flex-shrink: 0;
  .up-avatar {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: #fff;
    font-weight: 700;
    font-size: var(--text-2xl);
    flex-shrink: 0;
    position: relative;
    overflow: hidden;
    &.has-photo {
      overflow: hidden;
    }
    &.editable {
      cursor: pointer;
      &:hover {
        filter: brightness(0.85);
      }
    }
  }
  .up-avatar-img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    border-radius: 50%;
  }
  .up-avatar-edit {
    position: absolute;
    bottom: -4px;
    right: -4px;
    width: 22px;
    height: 22px;
    background: var(--neutral-0);
    border: 1.5px solid var(--neutral-200);
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--neutral-500);
    box-shadow: var(--shadow-xs);
    z-index: 3;
    cursor: pointer;
    pointer-events: auto;
    &:hover {
      color: var(--primary-500);
      border-color: var(--primary-300);
    }
  }
  .up-avatar-menu {
    position: absolute;
    top: 64px;
    left: 0;
    background: var(--neutral-0);
    border: 1px solid var(--neutral-100);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-lg);
    padding: 4px;
    z-index: 10;
    display: flex;
    flex-direction: column;
    min-width: 140px;
    button {
      display: block;
      width: 100%;
      padding: 6px 10px;
      border: none;
      background: none;
      font: inherit;
      font-size: var(--text-sm);
      color: var(--neutral-700);
      text-align: left;
      border-radius: var(--radius-sm);
      cursor: pointer;
      &:hover:not(:disabled) {
        background: var(--neutral-50);
      }
      &:disabled {
        opacity: .5;
        cursor: default;
      }
    }
    .up-avatar-menu-danger {
      color: var(--danger-base) !important;
    }
  }
  .up-photo-input {
    position: absolute;
    width: 0;
    height: 0;
    opacity: 0;
    pointer-events: none;
  }
  .up-photo-error {
    position: absolute;
    top: 64px;
    left: 0;
    font-size: var(--text-xs);
    color: var(--danger-base);
  }
}

/* ── change password ── */
.up-action-col {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-left: auto;
  align-items: stretch;
  flex-shrink: 0;
  .up-pw-btn {
    margin-left: 0;
  }
}
.up-pw-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  box-sizing: border-box;
  padding: 0 12px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-500);
  font: inherit;
  font-size: var(--text-xs);
  font-weight: 500;
  cursor: pointer;
  transition: all .1s;
  flex-shrink: 0;
  &:hover {
    border-color: var(--primary-400);
    color: var(--primary-500);
    background: var(--primary-50);
  }
}
.up-action-row {
  display: flex;
  gap: 6px;
  .up-pw-btn {
    flex: 1 1 0;
  }
}
.up-icon-btn {
  padding: 0;
  justify-content: center;
  &.active {
    border-color: var(--primary-400);
    color: var(--primary-600);
    background: var(--primary-50);
  }
}
.up-logout-btn:hover {
  border-color: var(--danger-base);
  color: var(--danger-dark);
  background: var(--danger-light);
}
.up-locale-btn {
  padding-right: 8px;
}
.up-locale-select {
  border: none;
  background: none;
  outline: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
  padding: 0;
  appearance: none;
  -webkit-appearance: none;
  padding-right: 14px;
  background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' fill='none' stroke='%238490a5' stroke-width='2' viewBox='0 0 24 24'><polyline points='6,9 12,15 18,9'/></svg>");
  background-repeat: no-repeat;
  background-position: right center;
  background-size: 10px 10px;
  &:disabled {
    opacity: 0.5;
    cursor: progress;
  }
}
.up-pw-title {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--neutral-700);
}
.up-pw-form {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  padding: var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.up-pw-field {
  height: 32px;
  box-sizing: border-box;
  padding: 0 12px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-900);
  outline: none;
  &:focus {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 3px var(--primary-50);
  }
}
/* Multi-line inputs (invite emails, …) are exempt from the fixed height */
textarea.up-pw-field { height: auto; padding: 8px 12px; }
.up-pw-error {
  font-size: var(--text-xs);
  color: var(--danger-base);
  background: var(--danger-light);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
}
.up-pw-success {
  font-size: var(--text-xs);
  color: var(--success-dark);
  background: var(--success-light);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
}
.up-pw-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.up-pw-danger {
  padding: 6px 14px;
  border: none;
  border-radius: var(--radius-md);
  background: var(--danger-light);
  color: var(--danger-base);
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  transition: all .1s;
  &:hover {
    background: var(--danger-base);
    color: #fff;
  }
}
.up-color-picker {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
  pointer-events: none;
}
.up-profile-info {
  flex: 1;
  min-width: 0;
  .up-name {
    margin: 0;
    font-size: var(--text-xl);
    font-weight: 700;
    color: var(--neutral-900);
    font-family: var(--font-display);
  }
  .up-email {
    font-size: var(--text-xs);
    color: var(--neutral-500);
    display: block;
    margin-top: 1px;
  }
  .up-meta {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    margin-top: 4px;
    flex-wrap: wrap;
  }
}
.up-role-badge {
  font-size: var(--text-xs);
  font-weight: 600;
  padding: 2px 10px;
  border-radius: var(--radius-full);
  &.master {
    background: var(--warning-light);
    color: var(--warning-dark);
  }
  &.user {
    background: var(--neutral-100);
    color: var(--neutral-600);
  }
}
.up-team-badge {
  font-size: var(--text-xs);
  font-weight: 500;
  padding: 2px 10px;
  border-radius: var(--radius-full);
  background: var(--primary-50);
  color: var(--primary-600);
}
.up-status-badge {
  font-size: var(--text-xs);
  font-weight: 500;
  padding: 2px 10px;
  border-radius: var(--radius-full);
  &.active {
    background: var(--success-light);
    color: var(--success-dark);
  }
  &.inactive {
    background: var(--danger-light);
    color: var(--danger-dark);
  }
}
.up-completion {
  font-family: var(--font-mono);
  font-size: var(--text-xl);
  font-weight: 700;
  color: var(--neutral-600);
  background: var(--neutral-50);
  padding: 6px 16px;
  border-radius: var(--radius-full);
  flex-shrink: 0;
}

/* ── Stats ── */
.up-stats {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: var(--space-3);
}
.up-stat-card {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  padding: var(--space-3) var(--space-4);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
}
.up-stat-clickable {
  cursor: pointer;
  transition: border-color .1s, box-shadow .1s;
  &:hover {
    border-color: var(--primary-300);
    box-shadow: 0 0 0 3px var(--primary-50);
  }
}
.up-goto-link {
  margin-left: auto;
  width: 22px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  color: var(--primary-500);
  font-size: var(--text-base);
  border-radius: var(--radius-sm);
  cursor: pointer;
  &:hover {
    background: var(--primary-50);
    color: var(--primary-600);
  }
}
.up-stat-num {
  font-family: var(--font-mono);
  font-size: var(--text-xl);
  font-weight: 700;
  color: var(--neutral-900);
  &.done { color: var(--success-base); }
  &.todo { color: var(--neutral-700); }
  &.ip { color: var(--primary-500); }
  &.blocked { color: var(--danger-base); }
  &.due { color: var(--danger-base); }
}
.up-stat-due-num {
  font-family: var(--font-mono);
  font-size: var(--text-xl);
  font-weight: 700;
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
}
.up-stat-due-soon { color: var(--warning-base); }
.up-stat-due-sep { color: var(--neutral-300); font-size: 0.85em; }
.up-stat-due-over { color: var(--danger-base); }
.up-stat-label-row {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.up-stat-icon {
  width: 12px;
  height: 12px;
  color: var(--neutral-400);
  flex-shrink: 0;
  &.todo { color: var(--neutral-500); }
  &.ip { color: var(--primary-500); }
  &.done { color: var(--success-base); }
  &.blocked { color: var(--danger-base); }
}
.up-token-docs-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--primary-500);
  text-decoration: none;
  &:hover {
    color: var(--primary-600);
    text-decoration: underline;
  }
}
/* Buttons that read as the same small links as "API Docs". The family and weight are inherited one
   by one: the `font` shorthand would also reset the size back to the card title's. */
.up-token-mcp-btn,
.up-token-guide-btn {
  background: transparent;
  border: 0;
  padding: 0;
  cursor: pointer;
  font-family: inherit;
  font-weight: inherit;
}
.up-token-mcp-btn {
  margin-left: auto;
}
.up-token-mcp-btn + .up-token-docs-link,
.up-token-guide-btn + .up-token-docs-link {
  margin-left: 12px;
}
.up-token-guide {
  margin-bottom: 12px;
}
.up-stat-label {
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

/* ── Cards ── */
.up-card {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-xl);
  box-shadow: var(--shadow-xs);
  padding: var(--space-4) var(--space-5);
  box-sizing: border-box;
  max-width: 100%;
}

/* ── API token ── */
.up-token-help {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  margin: 0 0 var(--space-3) 0;
  line-height: 1.5;
}
.up-token-created {
  background: var(--warning-light);
  border: 1px solid var(--warning-base);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
  margin-bottom: var(--space-3);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.up-token-created-title {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--warning-dark);
}
.up-token-created-row {
  display: flex;
  gap: 6px;
  align-items: center;
}
.up-token-value {
  flex: 1;
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  word-break: break-all;
  background: var(--neutral-0);
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--neutral-200);
  color: var(--neutral-900);
}
.up-settings-field-label {
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.up-invite-link-row {
  display: flex;
  gap: 6px;
  align-items: center;
}
.up-invite-textarea {
  resize: vertical;
  min-height: 80px;
  font-family: inherit;
  margin-top: var(--space-3);
}
.up-token-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.up-token-expire-row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.up-token-radio {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  cursor: pointer;
  input {
    margin: 0;
  }
}
.up-token-toolbar {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-4);
}
/* Pushes the spinner and the buttons after it to the right edge. */
.up-token-spin {
  margin-left: auto;
  color: var(--neutral-400);
}
.up-token-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 8px 0;
  border-top: 1px solid var(--neutral-50);
  margin-top: var(--space-4);
}
.up-token-info {
  flex: 1;
  min-width: 0;
}
.up-token-name {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-900);
}
.up-token-scopes {
  display: grid;
  gap: var(--space-1);
}
.up-token-scopes-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-700);
}
.up-token-scopes-help {
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.up-token-scope-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
/* Same pill vocabulary as the agent token screen, which already picks scopes this way. */
.up-token-scope {
  padding: 3px 10px;
  border-radius: var(--radius-full);
  border: 1px solid var(--neutral-200);
  background: var(--neutral-0);
  font: inherit;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  transition: all .1s;

  &:hover { border-color: var(--neutral-300); }
  &.active { border-color: var(--primary-400); background: var(--primary-50); color: var(--primary-700); font-weight: 600; }
}
.up-token-edit-actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  margin-top: var(--space-1);
}
.up-token-scope:disabled {
  opacity: .45;
  cursor: not-allowed;
}
.up-token-scope-chip {
  padding: 1px var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--neutral-100);
  font-size: var(--text-xs);
  color: var(--neutral-600);
}

/* Marks a token an external app holds through the device flow, as opposed to one made here. */
.up-token-grant {
  margin-left: var(--space-2);
  font-size: var(--text-xs);
  font-weight: 400;
  color: var(--primary-700);
  background: var(--primary-50);
  border-radius: var(--radius-sm);
  padding: 1px var(--space-2);
}
.up-token-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  margin-top: 2px;
}
.up-token-prefix {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-600);
  background: var(--neutral-50);
  padding: 1px 5px;
  border-radius: var(--radius-sm);
}
.up-token-expired {
  color: var(--danger-base);
  font-weight: 500;
}
.up-card-title {
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-900);
  margin-bottom: var(--space-3);
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.up-card-icon {
  width: 16px;
  height: 16px;
  color: var(--neutral-500);
  flex-shrink: 0;
}
.up-webhook-card .up-pw-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  justify-content: flex-start;
}
.up-settings-card {
  .up-card-title { margin-bottom: var(--space-3); }
  display: flex; flex-direction: column; gap: var(--space-3);
}
.up-settings-section {
  padding: var(--space-3) 0;
  border-bottom: 1px solid var(--neutral-50);
  &:first-of-type { padding-top: 0; }
  &:last-of-type { border-bottom: none; padding-bottom: 0; }
}
.up-org-switch-list { display: flex; flex-direction: column; gap: 6px; }
.up-org-switch-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  &:not(.active):hover { border-color: var(--primary-400); background: var(--primary-50); }
  &.active { border-color: var(--primary-400); background: var(--primary-50); }
}
.up-org-switch-main {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  flex: 1;
  min-width: 0;
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-align: left;
  &:disabled { cursor: default; }
}
.up-org-switch-side {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  flex-shrink: 0;
}
.up-org-default-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 6px;
  border: none;
  background: none;
  cursor: pointer;
  font-size: var(--text-xs);
  color: var(--neutral-500);
  border-radius: var(--radius-sm);
  white-space: nowrap;
  &:hover { color: var(--neutral-700); background: var(--neutral-50); }
  &.on { color: var(--primary-600); font-weight: 600; }
}
.up-org-default-dot {
  width: 13px;
  height: 13px;
  border-radius: 50%;
  border: 1.5px solid var(--neutral-300);
  flex-shrink: 0;
  box-sizing: border-box;
  .up-org-default-toggle.on & {
    border-color: var(--primary-500);
    background:
      radial-gradient(circle, var(--primary-500) 0 3px, transparent 4px);
  }
}
.up-org-switch-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: 50%;
  color: #fff;
  font-weight: 600;
  font-size: 0.8rem;
  flex-shrink: 0;
  overflow: hidden;
  img { width: 100%; height: 100%; object-fit: cover; }
}
.up-org-switch-text { display: flex; flex-direction: column; min-width: 0; flex: 1; }
.up-org-switch-name { font-size: var(--text-sm); font-weight: 600; color: var(--neutral-800); }
.up-org-switch-slug { font-size: var(--text-xs); color: var(--neutral-500); font-family: var(--font-mono); }
.up-org-switch-meta { font-size: var(--text-xs); color: var(--primary-600); font-weight: 600; }
.up-org-switch-current { font-size: var(--text-xs); font-weight: 600; color: var(--primary-600); flex-shrink: 0; }
.up-settings-section-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-bottom: var(--space-2);
}
.up-section-icon {
  width: 14px;
  height: 14px;
  flex-shrink: 0;
  color: var(--neutral-400);
}
.up-settings-form {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  .up-pw-actions { justify-content: flex-start; }
}
.up-initial-route-select {
  width: 100%;
  height: 34px;
  padding: 7px 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-800);
  font: inherit;
  font-size: var(--text-sm);
  cursor: pointer;
  &:focus { outline: none; border-color: var(--primary-400); }
}
.up-webhook-saved {
  font-size: var(--text-xs);
  color: var(--success-dark);
}
.up-slack-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--neutral-700);
  cursor: pointer;
  user-select: none;
  input[type="checkbox"] { cursor: pointer; }
  input[disabled] { cursor: default; }
}

.up-notify-events {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.up-notify-event-item {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--neutral-700);
  cursor: pointer;
  user-select: none;
  input[type="checkbox"] { cursor: pointer; }
  input[disabled] { cursor: default; }
}

/* Toggle switches (email opt-in, …) */
.up-switch {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--neutral-700);
  cursor: pointer;
  user-select: none;

  input { position: absolute; opacity: 0; width: 0; height: 0; }
  input:disabled + .up-switch-track { opacity: 0.5; cursor: default; }
}
.up-switch-track {
  position: relative;
  width: 38px;
  height: 22px;
  border-radius: var(--radius-full);
  background: var(--neutral-300);
  transition: background 0.15s;
  flex-shrink: 0;

  &::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: var(--neutral-0);
    transition: transform 0.15s;
  }
}
.up-switch input:checked + .up-switch-track { background: var(--primary-500); }
.up-switch input:checked + .up-switch-track::after { transform: translateX(16px); }
.up-switch-text { line-height: 1; }

.up-empty {
  text-align: left;
  font-size: var(--text-xs);
  padding: var(--space-2) 0;
}

/* ── Status bar ── */
.up-bar {
  display: flex;
  height: 8px;
  border-radius: var(--radius-full);
  overflow: hidden;
  background: var(--neutral-100);
  margin-bottom: var(--space-3);
}
.up-bar-seg {
  min-width: 4px;
  transition: flex .3s;
}
.up-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.up-legend-chip {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--text-xs);
  color: var(--neutral-600);
  strong {
    font-weight: 600;
  }
}
.up-legend-chip-clickable {
  cursor: pointer;
  padding: 2px 6px;
  border-radius: var(--radius-sm);
  transition: background .1s;
  &:hover {
    background: var(--neutral-100);
    color: var(--neutral-900);
  }
}
.up-legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

/* ── Projects ── */
.up-project-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: 6px 0;
  font-size: var(--text-sm);
  & + & {
    border-top: 1px solid var(--neutral-50);
  }
}
.up-project-row-click {
  cursor: pointer;
  border-radius: var(--radius-sm);
  transition: background .1s;
  &:hover {
    background: var(--neutral-25);
  }
}
.up-proj-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
}
.up-proj-name {
  flex: 1;
  color: var(--neutral-800);
  font-weight: 500;
}
.up-proj-prefix {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
.up-proj-cats {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  .pill {
    cursor: pointer;
    &:hover {
      filter: brightness(0.92);
    }
  }
}

/* ── Tags ── */
.up-tags-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.up-tag-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  border-radius: var(--radius-full);
  background: var(--neutral-100);
  color: var(--neutral-700);
  font-size: var(--text-xs);
  font-weight: 500;
  cursor: pointer;
  transition: background .1s, color .1s;
  &:hover {
    background: var(--primary-50);
    color: var(--primary-700);
  }
  em {
    font-style: normal;
    font-family: var(--font-mono);
    font-size: var(--text-xxs);
    color: var(--neutral-500);
  }
}

/* ── Issue rows ── */
.up-issue-row {
  display: grid;
  grid-template-columns: 1fr 60px 52px 90px 80px;
  align-items: center;
  gap: var(--space-2);
  padding: 5px 0;
  font-size: var(--text-sm);
  border-radius: var(--radius-sm);
  &:hover {
    background: var(--neutral-25);
  }
  & + & {
    border-top: 1px solid var(--neutral-50);
  }
}
.up-issue-code {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  color: var(--neutral-500);
  cursor: pointer;
  &:hover {
    color: var(--primary-500);
  }
}
.up-issue-title {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--neutral-800);
  cursor: pointer;
  &:hover {
    color: var(--primary-600);
  }
}
.up-issue-status {
  position: relative;
  justify-self: center;
}
.up-issue-due {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  white-space: nowrap;
  text-align: right;
}
.up-issue-date {
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  text-align: right;
  white-space: nowrap;
}

/* ── Mini pager ── */
.up-mini-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  margin-top: var(--space-2);
  button {
    width: 24px;
    height: 24px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-sm);
    background: var(--neutral-0);
    color: var(--neutral-600);
    font-size: var(--text-sm);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    &:hover:not(:disabled) {
      background: var(--neutral-50);
    }
    &:disabled {
      opacity: .3;
      cursor: default;
    }
  }
  span {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--neutral-500);
  }
}
.up-pager-spinner {
  display: inline-block;
  width: 12px;
  height: 12px;
  border: 2px solid var(--neutral-200);
  border-top-color: var(--primary-500);
  border-radius: 50%;
  animation: up-spin .6s linear infinite;
}
@keyframes up-spin {
  to { transform: rotate(360deg); }
}

/* ── Pill ── */
.pill {
  /* Tone/shared properties defined in the global .pill in main.scss. Overrides only here. */
  gap: 4px;
  flex-shrink: 0;
  border: none;
  outline: none;
}
.pill-sm {
  cursor: default;
  justify-self: center;
}
/* The .pill.{neutral,info,primary,warning,success,danger} tone variants come from the global
   stylesheet (main.scss) */

/* ── Activity Timeline ── */
.up-activity-card {
  height: fit-content;
}
.up-timeline {
  display: flex;
  flex-direction: column;
}
.up-tl-item {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-2) 0;
  position: relative;
  & + & {
    border-top: 1px solid var(--neutral-50);
  }
  &:not(:last-child)::before {
    content: '';
    position: absolute;
    left: 11px;
    top: 32px;
    bottom: -4px;
    width: 1px;
    background: var(--neutral-100);
  }
}

.up-tl-icon {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  background: var(--neutral-100);
  color: var(--neutral-500);
  &.created { background: var(--success-light); color: var(--success-base); }
  &.status_changed { background: var(--primary-50); color: var(--primary-500); }
  &.assigned { background: var(--warning-light); color: var(--warning-dark); }
  &.commented { background: var(--success-light); color: var(--success-base); }
  &.release_linked { background: var(--info-light); color: var(--info-base); }
  &.updated { background: var(--neutral-100); color: var(--neutral-500); }
}

.up-tl-body {
  flex: 1;
  min-width: 0;
}
.up-tl-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  margin-bottom: 1px;
}
.up-tl-issue {
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--primary-500);
  cursor: pointer;
  &:hover {
    text-decoration: underline;
  }
  &.up-tl-audit {
    cursor: default;
    &:hover { text-decoration: none; }
  }
}
.up-tl-time {
  font-size: var(--text-xxs);
  color: var(--neutral-500);
  flex-shrink: 0;
}
.up-tl-time-click { cursor: pointer; }
.up-tl-time-click:hover { color: var(--neutral-600); text-decoration: underline; }
.up-tl-desc {
  font-size: var(--text-xs);
  color: var(--neutral-600);
  line-height: 1.4;
  word-break: break-word;
  overflow-wrap: anywhere;
}
.up-tl-desc-actor {
  display: flex;
  align-items: center;
  gap: 5px;
}
.up-tl-actor-ava { flex-shrink: 0; }
.up-tl-issue-title {
  font-size: var(--text-xs);
  color: var(--neutral-500);
  margin-top: 1px;
  word-break: break-word;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* ── Pager ── */
.up-pager {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-3);
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
  button {
    padding: 4px 12px;
    border: 1px solid var(--neutral-200);
    border-radius: var(--radius-md);
    background: var(--neutral-0);
    font-size: var(--text-xs);
    color: var(--neutral-600);
    cursor: pointer;
    &:hover:not(:disabled) {
      background: var(--neutral-50);
    }
    &:disabled {
      opacity: .3;
      cursor: default;
    }
  }
  span {
    font-family: var(--font-mono);
    font-size: var(--text-xs);
    color: var(--neutral-500);
  }
}

/* ── Responsive ── */
@container (max-width: 960px) {
  .up-split {
    grid-template-columns: 1fr;
  }
}

@container (max-width: 872px) {
  .up-issue-row {
    grid-template-columns: auto auto 1fr auto auto auto auto;
    grid-template-rows: auto auto;
    column-gap: var(--space-2);
    row-gap: 4px;
    > *:nth-child(1) { grid-row: 1; grid-column: 1 / -1; font-size: var(--text-sm); }
    > *:nth-child(2) { grid-row: 2; grid-column: 1; justify-self: start; }
    > *:nth-child(3) { grid-row: 2; grid-column: 2; justify-self: start; }
    > *:nth-child(4) { grid-row: 2; grid-column: 3; justify-self: start; }
    > *:nth-child(5) { grid-row: 2; grid-column: 4; justify-self: end; }
  }
}

@container (max-width: 768px) {
  .up-page {
    padding: 0 var(--space-2);
    box-sizing: border-box;
    width: 100%;
  }
  .up-split {
    overflow: hidden;
  }
  .up-card {
    padding: var(--space-3);
    min-width: 0;
    overflow: hidden;
    box-sizing: border-box;
  }
  .up-profile-card {
    flex-wrap: wrap;
    padding: var(--space-3);
  }
  .up-profile-info {
    width: 100%;
  }
  .up-completion {
    margin-left: auto;
  }
  .up-stats {
    grid-template-columns: repeat(6, 1fr);
  }
  .up-activity-card {
    max-height: calc(100vh - var(--header-h));
    overflow: hidden;
    display: flex;
    flex-direction: column;
    .up-card-title,
    .up-empty,
    .up-mini-pager {
      flex: 0 0 auto;
    }
    .up-timeline {
      flex: 1 1 auto;
      overflow-y: auto;
      min-height: 0;
    }
  }
  .up-tl-desc, .up-tl-issue-title {
    word-break: break-word;
    white-space: normal;
  }
}

@container (max-width: 650px) {
  .up-stats {
    grid-template-columns: repeat(3, 1fr);
  }
}

@container (max-width: 400px) {
  .up-action-col {
    flex: 1 0 100%;
    flex-direction: column;
    margin-left: 0;
    align-items: stretch;
    gap: var(--space-2);
    .up-pw-btn {
      justify-content: center;
    }
    .up-action-row {
      display: flex;
      gap: var(--space-2);
      .up-pw-btn {
        flex: 1 1 0;
      }
    }
  }
  .up-stats {
    grid-template-columns: repeat(2, 1fr);
  }
}


/* ── activity timeline — audit event (login etc.) row ── */
.up-tl-audit { color: var(--primary-700); font-weight: 600; }
.up-tl-audit-diff {
  margin-top: 4px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--text-xxs);
  font-family: var(--font-mono);
  color: var(--neutral-600);
}
.up-tl-audit-diff-row {
  display: flex;
  align-items: baseline;
  gap: 6px;
  flex-wrap: wrap;
}
.up-tl-audit-diff-field { color: var(--neutral-500); }
.up-tl-audit-diff-old { color: var(--neutral-500); text-decoration: line-through; }
.up-tl-audit-diff-arrow { color: var(--neutral-500); }
.up-tl-audit-diff-new { color: var(--neutral-800); font-weight: 600; }
.up-tl-meta-ip { font-family: var(--font-mono); color: var(--neutral-700); margin-right: 8px; }
.up-tl-meta-ua { color: var(--neutral-500); }
</style>
