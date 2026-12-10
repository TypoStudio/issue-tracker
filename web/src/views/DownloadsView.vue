<template>
  <div class="dl-page">
    <div v-if="!hasAnyLink && !extraItems.length" class="dl-empty">
      <p class="dl-empty-text">{{ t('views.downloads.empty') }}</p>
      <RouterLink v-if="isOrgAdmin" class="dl-empty-link" :to="{ name: 'settings-org' }">
        {{ t('views.downloads.emptyOwnerCta') }}
      </RouterLink>
    </div>

    <!-- Simple Issue Tracker, the desktop app (built from `app/`), published under the same
         `desktopApp` record and update channel as the old desktop shell — one product, one card. -->
    <section v-if="hasAnyLink" class="dl-desktop">
      <div class="dl-head">
        <span v-if="desktop?.version" class="dl-version">v{{ desktop.version }}</span>
        <a v-if="desktop?.releaseNotesUrl" class="dl-notes" :href="desktop.releaseNotesUrl" target="_blank" rel="noopener">
          {{ t('views.downloads.releaseNotes') }}
        </a>
        <span v-if="appUpdate && !appUpdate.available && !behindPublished" class="dl-installed">
          {{ t('views.downloads.upToDate', { current: appUpdate.currentVersion }) }}
        </span>
      </div>

      <!-- An available update is the one thing on this page that asks for an action, so it gets a
           band of its own instead of a link tucked in beside the version. -->
      <div v-if="appUpdate?.available && appUpdate.version" class="dl-update-bar">
        <span class="dl-update-text">
          {{ t('views.downloads.updateAvailable', { current: appUpdate.currentVersion, next: appUpdate.version }) }}
        </span>
        <button type="button" class="dl-update-btn" :disabled="updating" @click="runUpdate">
          {{ updating ? t('views.downloads.updating') : t('app.update.install') }}
        </button>
      </div>

      <!-- The published version is newer than what is installed, yet the updater offers nothing:
           the update manifest on the server is behind the version advertised here. Saying "up to
           date" would be wrong, so point at the installers below instead of hiding the gap. -->
      <div v-else-if="behindPublished" class="dl-update-bar is-manual">
        <span class="dl-update-text">
          {{ t('views.downloads.behindPublished', { current: appUpdate!.currentVersion, next: desktop!.version }) }}
        </span>
      </div>
      <p v-if="updateError" class="dl-update-error">{{ updateError }}</p>
      <!-- The check failed rather than answered. Without this the page looks identical to "up to
           date": both show nothing, and a broken check is invisible for as long as nobody thinks
           to compare the badge above with what is installed. -->
      <p v-else-if="appUpdateError" class="dl-update-error">
        {{ t('views.downloads.checkFailed', { reason: appUpdateError }) }}
      </p>

      <div class="dl-cards">
        <a v-if="desktop?.macUrl" class="dl-card" :href="desktop.macUrl" @click.prevent="startDownload('mac')">
          <!-- Platform marks are drawn inline: the icon packs cover app UI, not vendor logos. The
               paths live in the script so the extra cards below can draw the same marks. -->
          <svg class="dl-card-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path :d="MAC_MARK" />
          </svg>
          <span class="dl-card-os">macOS</span>
          <span class="dl-card-req">{{ t('views.downloads.requiresMac') }}</span>
          <span class="dl-card-file">{{ fileNameOf(desktop.macUrl) }}<span v-if="sizes[desktop.macUrl]" class="dl-card-size"> · {{ sizes[desktop.macUrl] }}</span></span>
        </a>
        <a v-if="desktop?.winUrl" class="dl-card" :href="desktop.winUrl" @click.prevent="startDownload('win')">
          <svg class="dl-card-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path :d="WIN_MARK" />
          </svg>
          <span class="dl-card-os">Windows</span>
          <span class="dl-card-req">{{ t('views.downloads.requiresWin') }}</span>
          <span class="dl-card-file">{{ fileNameOf(desktop.winUrl) }}<span v-if="sizes[desktop.winUrl]" class="dl-card-size"> · {{ sizes[desktop.winUrl] }}</span></span>
        </a>
      </div>

      <section class="dl-guide">
        <h2 class="dl-guide-title">{{ t('views.downloads.installTitle') }}</h2>
        <p class="dl-guide-line">{{ t('views.downloads.installMac') }}</p>
        <p class="dl-guide-line">{{ t('views.downloads.installWin') }}</p>
        <h2 class="dl-guide-title">{{ t('views.downloads.firstRunTitle') }}</h2>
        <p class="dl-guide-line">{{ t('views.downloads.firstRun') }}</p>
        <p class="dl-guide-line dl-callout" role="note">{{ t('views.downloads.blockedHint') }}</p>
        <div class="dl-host-row">
          <code class="dl-host">{{ serverHost }}</code>
          <button type="button" class="dl-copy" @click="copyHost">
            {{ copied ? t('views.downloads.copied') : t('views.downloads.copy') }}
          </button>
        </div>
      </section>
    </section>

    <!-- Org-managed extra entries (IST-56) — mobile apps, store links, in-house tools — below the
         app card, in the order the org saved them. Absent when there are none. -->
    <section v-if="extraItems.length" class="dl-extra" :class="{ 'dl-stacked': hasAnyLink }">
      <div class="dl-cards">
        <a v-for="item in extraItems" :key="item.id" class="dl-card" :href="item.url" target="_blank" rel="noopener">
          <svg
            v-if="'fill' in platformMark(item.type)"
            class="dl-card-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"
          ><path :d="(platformMark(item.type) as { fill: string }).fill" /></svg>
          <svg
            v-else
            class="dl-card-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
            v-html="(platformMark(item.type) as { stroke: string }).stroke"
          ></svg>
          <span class="dl-card-os">{{ item.title }}</span>
          <span class="dl-card-req">
            {{ t(`views.downloads.itemType.${item.type}`) }}<template v-if="item.version"> · v{{ item.version }}</template>
          </span>
          <span class="dl-card-file">{{ hostOf(item.url) }}</span>
        </a>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { get } from '@/api/client'
import { isTauri, checkAppUpdate, installAppUpdate, appUpdateError, type AppUpdateInfo } from '@/utils/tauri'
import { useOrgStore } from '@/stores/orgStore'
import { MAC_MARK, WIN_MARK, platformMark } from '@/utils/platformMarks'

const { t } = useI18n()
const orgStore = useOrgStore()

// The links live on the org record and are only loaded at boot, so a version bumped meanwhile
// would keep showing stale until the next sign-in. Refresh the memberships on entry — the current
// values stay on screen while the request is in flight.
onMounted(async () => {
  orgStore.fetchMemberships()
  // Desktop only. The page advertises the published build, so it should also say which one is
  // installed: otherwise the update prompt at sign-in is the only thing that ever compares them,
  // and someone who opens this page mid-session has no way to tell they are behind.
  if (isTauri()) appUpdate.value = await checkAppUpdate()
})

const appUpdate = ref<AppUpdateInfo | null>(null)
const updating = ref(false)
const updateError = ref('')

async function runUpdate() {
  updating.value = true
  updateError.value = ''
  try {
    // Installing restarts the app, so nothing after this runs on success.
    await installAppUpdate()
  } catch (e: any) {
    updateError.value = e?.message || t('app.update.failed')
  } finally {
    updating.value = false
  }
}

// Newest first by version number, so a missing or malformed part just sorts low.
function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0)
  const pb = b.split('.').map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

// Installed older than the version this page advertises. Normally the updater catches that first;
// this only turns true when the update manifest was not published alongside the org setting.
const behindPublished = computed(() => {
  const installed = appUpdate.value?.currentVersion
  const published = desktop.value?.version
  if (!installed || !published) return false
  return compareVersions(installed, published) < 0
})

const desktop = computed(() => orgStore.activeMembership?.desktopApp || null)
const hasAnyLink = computed(() => Boolean(desktop.value?.macUrl || desktop.value?.winUrl))
const isOrgAdmin = computed(() => orgStore.isOrgAdmin)

// Extra entries the org manages itself (IST-56), shown as-is in the stored order.
const extraItems = computed(() => orgStore.activeMembership?.downloadItems || [])

// The address users type into the desktop app's server picker — this deployment's own origin.
// The scheme is included on purpose: without one the app assumes https and has to fall back,
// which matters for deployments served over plain http.
const serverHost = computed(() => window.location.origin)

// Download sizes, keyed by URL. Read with a HEAD request rather than stored alongside the links:
// the owner types the URLs in by hand, and a size entered there would drift from the real file.
// A link served from another origin without CORS simply yields nothing and the size stays hidden.
const sizes = ref<Record<string, string>>({})

watch(() => [desktop.value?.macUrl, desktop.value?.winUrl], (urls) => {
  for (const url of urls) {
    if (!url || sizes.value[url]) continue
    void loadSize(url)
  }
}, { immediate: true })

async function loadSize(url: string) {
  try {
    const res = await fetch(url, { method: 'HEAD' })
    const bytes = Number(res.headers.get('content-length'))
    if (res.ok && bytes > 0) sizes.value[url] = formatBytes(bytes)
  } catch { /* cross-origin or unreachable — leave the size off */ }
}

function formatBytes(bytes: number): string {
  const mb = bytes / 1024 / 1024
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

// Downloads go through the API so the server can record who took which build
// (`desktop_app.downloaded` in the audit log) before handing back the URL to navigate to.
// The href stays on the element as a fallback: if the call fails, or the link is opened with a
// middle-click or "copy link address", the download still works — just unrecorded.
async function startDownload(os: 'mac' | 'win') {
  const direct = os === 'mac' ? desktop.value?.macUrl : desktop.value?.winUrl
  const orgId = orgStore.activeOrgId
  if (!orgId) { if (direct) window.location.href = direct; return }
  try {
    const res = await get<{ url: string }>(`/orgs/${orgId}/desktop-app/download?os=${os}`)
    window.location.href = res.url
  } catch {
    if (direct) window.location.href = direct
  }
}

const copied = ref(false)
async function copyHost() {
  try {
    await navigator.clipboard.writeText(serverHost.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1200)
  } catch { /* clipboard unavailable — ignore */ }
}

// Extra entries are as often store pages as files, so their cards show where the link goes.
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

// The trailing path segment, so each card shows what will actually be downloaded.
function fileNameOf(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split('/').pop() || url)
  } catch {
    return url
  }
}
</script>

<style scoped lang="scss">
.dl-page {
  padding: var(--space-6);
  max-width: 860px;
}

.dl-head {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin-bottom: var(--space-5);
}

.dl-version {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--primary-600);
  background: var(--primary-50);
  border-radius: var(--radius-full);
  padding: 2px var(--space-3);
}

.dl-notes {
  font-size: var(--text-sm);
  color: var(--neutral-500);

  &:hover {
    color: var(--primary-600);
  }
}

.dl-installed {
  font-size: var(--text-sm);
  color: var(--neutral-500);
}

.dl-update-bar.is-manual {
  border-color: var(--warning-base);
  background: var(--warning-light);

  .dl-update-text {
    color: var(--warning-dark);
  }
}

.dl-update-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  flex-wrap: wrap;
  margin-bottom: var(--space-5);
  padding: var(--space-4) var(--space-5);
  border: 1px solid var(--primary-200);
  border-radius: var(--radius-lg);
  background: var(--primary-50);
}

.dl-update-text {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--primary-700);
}

.dl-update-btn {
  padding: var(--space-2) var(--space-5);
  border: 1px solid var(--primary-600);
  border-radius: var(--radius-md);
  background: var(--primary-600);
  color: var(--neutral-0);
  font-family: inherit;
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--primary-700);
    border-color: var(--primary-700);
  }

  &:disabled {
    background: var(--neutral-300);
    border-color: var(--neutral-300);
    cursor: default;
  }
}

.dl-update-error {
  margin: calc(-1 * var(--space-3)) 0 var(--space-4);
  font-size: var(--text-sm);
  color: var(--danger);
}

.dl-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: var(--space-4);
}

.dl-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-5);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-lg);
  background: var(--neutral-0);
  color: inherit;
  transition: border-color 0.15s, box-shadow 0.15s;

  &:hover {
    border-color: var(--primary-400);
    box-shadow: var(--shadow-sm);
  }
}

.dl-card-icon {
  width: 28px;
  height: 28px;
  color: var(--neutral-700);
}

.dl-card-os {
  font-size: var(--text-lg);
  font-weight: 600;
}

.dl-card-req {
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.dl-card-file {
  font-size: var(--text-xs);
  color: var(--neutral-400);
  word-break: break-all;
}

.dl-card-size {
  white-space: nowrap;
}

.dl-guide {
  margin-top: var(--space-8);
}

.dl-guide-title {
  font-size: var(--text-base);
  font-weight: 600;
  margin: var(--space-5) 0 var(--space-2);
}

.dl-guide-line {
  font-size: var(--text-sm);
  color: var(--neutral-600);
  line-height: 1.7;
}

/* Must-read hint: boxed so it stands apart from the plain guide lines. */
.dl-callout {
  margin-top: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--warning-light);
  border: 1px solid var(--warning-base);
  border-left-width: 4px;
  border-radius: var(--radius-md);
  color: var(--neutral-800);
}

.dl-host-row {
  display: flex;
  /* stretch, so the button matches the address box regardless of their font sizes */
  align-items: stretch;
  gap: var(--space-2);
  margin-top: var(--space-2);
}

.dl-host {
  display: inline-flex;
  align-items: center;
  padding: var(--space-1) var(--space-3);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font-size: var(--text-sm);
}

.dl-copy {
  display: inline-flex;
  align-items: center;
  padding: var(--space-1) var(--space-3);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-600);
  font-size: var(--text-xs);
  cursor: pointer;

  &:hover {
    border-color: var(--primary-400);
    color: var(--primary-600);
  }
}

/* The rule above the extra entries when the app card is on the page too. Keyed on a class rather
   than on `:not(:first-child)` so the empty state and the update bar cannot decide where the page
   draws a line. */
.dl-stacked {
  margin-top: var(--space-8);
  padding-top: var(--space-6);
  border-top: 1px solid var(--neutral-200);
}

.dl-empty {
  padding: var(--space-8) var(--space-6);
  text-align: center;
}

.dl-empty-text {
  color: var(--neutral-500);
  font-size: var(--text-sm);
}

.dl-empty-link {
  display: inline-block;
  margin-top: var(--space-3);
  font-size: var(--text-sm);
  color: var(--primary-600);
}
</style>
