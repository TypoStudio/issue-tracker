<template>
  <div v-if="blocked" class="wp it-shell wp-center">
    <p class="wp-h">{{ wt('blocked.title') }}</p>
    <p class="wp-sub">{{ wt('blocked.desc') }}</p>
  </div>

  <!-- Booting. Nothing was drawn until config came back, so opening the panel early showed an
       empty box with no sign that anything was happening. -->
  <div v-else-if="!ready" class="wp it-shell wp-center">
    <LoadingInline block :label="wt('loading')" />
  </div>

  <div v-else class="wp it-shell" :class="{ 'is-expanded': editing }">
    <!-- Capturing takes a moment and nothing else should be touched meanwhile, so it covers the
         panel rather than sitting as one grey line inside the form. -->
    <!-- Anything the panel is busy with covers it: a report being filed or a comment posted is a
         write the user must not repeat, and a disabled button alone did not say so. -->
    <LoadingInline v-if="busyLabel" overlay :label="busyLabel" />

    <!-- Marking up a screenshot takes the whole panel — it is a canvas, not a field. -->
    <ShotEditor
      v-if="editing"
      class="wp-shot-editor"
      :file="editing.file"
      @cancel="editing = null"
      @save="onEdited"
    />
    <header class="wp-head">
      <button v-if="screen !== 'list'" type="button" class="modal-close wp-back" :aria-label="wt('detail.back')" @click="back">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
      </button>
      <span class="wp-title">{{ headerTitle }}</span>
      <button
        v-if="screen === 'list' && session"
        type="button"
        class="btn btn-primary btn-xs"
        @click="screen = 'form'"
      >
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        {{ wt('list.new') }}
      </button>
      <a
        v-if="screen === 'detail' && detail"
        class="btn btn-ghost btn-xs"
        :href="trackerIssueUrl"
        target="_blank"
        rel="noreferrer"
        :title="wt('detail.open')"
      >
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></svg>
        {{ wt('detail.open') }}
      </a>
      <button type="button" class="modal-close" :aria-label="wt('close')" @click="close">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </header>

    <!-- signed out -->
    <section v-if="!session" key="login" class="wp-body wp-center">
      <p class="wp-h">{{ wt('login.title') }}</p>
      <p class="wp-sub">{{ wt('login.desc', { org: config?.orgName || '' }) }}</p>
      <button type="button" class="btn btn-primary" @click="signIn">{{ wt('login.button') }}</button>
      <p v-if="loginPending" class="wp-sub">{{ wt('login.pending') }}</p>
      <p v-if="loginFailed" class="wp-err">{{ wt('login.failed') }}</p>
    </section>

    <!-- list -->
    <section v-else-if="screen === 'list'" key="list" class="wp-body">
      <p v-if="fixedNotice" class="wp-notice">{{ wt('list.fixed', { code: fixedNotice }) }}</p>
      <LoadingInline v-if="!listLoaded" block :label="wt('loading')" />
      <p v-else-if="!issues.length" class="ui-empty">{{ wt('list.empty') }}</p>
      <ul v-else class="wp-list">
        <li v-for="issue in issues" :key="issue.id">
          <!-- Two lines: everything that describes the issue on the first, the title on the second.
               The date sits at the far right of the first line, where the eye can scan a column of
               them instead of hunting for it after each title. -->
          <button type="button" class="wp-row" @click="openIssue(issue.code)">
            <span class="wp-row-top">
              <span class="wp-chips">
                <span v-if="unreadKind(issue)" class="pill pill-sm wp-unread">
                  {{ wt(unreadKind(issue) === 'new' ? 'list.badge.new' : 'list.badge.updated') }}
                </span>
                <span class="pill pill-sm" :class="stateChip(issue).tone" :style="chipStyle(stateChip(issue))">
                  <span class="pill-dot" :class="stateChip(issue).tone" :style="chipDotStyle(stateChip(issue))"></span>{{ stateChip(issue).label }}
                </span>
                <span v-if="issue.type" class="pill pill-sm" :style="typeStyle(issue.type)">
                  <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="defaultTypeIcon(issue.type)"></svg>{{ typeLabel(issue.type) }}
                </span>
                <span class="wp-code">{{ issue.code }}</span>
              </span>
              <span class="wp-meta wp-row-date">{{ rowDate(issue) }}</span>
            </span>
            <span class="wp-row-title">{{ issue.title }}</span>
          </button>
        </li>
      </ul>
      <!-- Whose account this is, and the way out of it. On a shared admin machine the panel stays
           signed in for weeks, so the answer to "who am I filing this as" has to be on screen. -->
      <div class="wp-account">
        <!-- A session stored before the name was sent still works; it just has nothing to show. -->
        <span v-if="session?.userName" class="wp-who">
          <!-- The photo URL is presigned and expires well before the 30-day session, so a failure
               to load is expected rather than exceptional: fall back to the initial. -->
          <span class="avatar wp-avatar" :style="avatarStyle">
            <img v-if="session.userAvatar && avatarOk" :src="session.userAvatar" alt="" @error="avatarOk = false" />
            <template v-else>{{ session.userName.charAt(0) }}</template>
          </span>
          <span class="wp-meta">{{ wt('account.signedIn', { name: session.userName }) }}</span>
        </span>
        <span v-else></span>
        <button type="button" class="btn-mini" :disabled="signingOut" @click="signOut">
          {{ wt('account.signOut') }}
        </button>
      </div>
    </section>

    <!-- create -->
    <!-- Files can be dropped anywhere on the form, not only onto a small target. -->
    <section
      v-else-if="screen === 'form'"
      key="form"
      class="wp-body wp-form"
      @dragover.prevent="dragOver = true"
      @dragleave="dragOver = false"
      @drop.prevent="onDrop"
    >
      <div v-if="dragOver" class="wp-drop-hint">{{ wt('form.file.drop') }}</div>
      <input v-model="form.title" type="text" class="title-input" :placeholder="wt('form.title.placeholder')" />

      <div class="wp-form-scroll">

        <!-- The editor could not be fetched; a textarea still files a report. -->
        <textarea
          v-if="editorFailed"
          v-model="form.description"
          class="field wp-textarea wp-editor-fallback"
          rows="6"
          :placeholder="wt('form.description.placeholder')"
        />
        <!-- The tracker's own editor, with the panel's uploader: a pasted image must not travel
             through the app client, whose 401 handling would navigate this iframe to /login. -->
        <RichEditor
          v-else
          ref="editorRef"
          v-model="form.description"
          :placeholder="wt('form.description.placeholder')"
          :assignees="[]"
          :uploader="uploadEditorImage"
          hide-modes
        />

        <div class="prop-row">
          <span class="prop-label">{{ wt('form.priority') }}</span>
          <div class="prop-value wp-dd">
            <!-- The tracker's own priority control: a tone pill carrying the priority icon, opening a
                 menu of the same pills. Same tone table and icons, imported from utils/priority. -->
            <button type="button" class="pill pill-lg" :class="priorityToneMap[form.priority]" @click.stop="prioOpen = !prioOpen">
              <span class="prio-icon" v-html="defaultPriorityIcon(form.priority)"></span>
              {{ wt(`priority.${form.priority}` as WidgetKey) }}
              <svg class="chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12"><path d="m6 9 6 6 6-6"/></svg>
            </button>
            <div v-if="prioOpen" class="wp-dd-menu">
              <button
                v-for="p in PRIORITY_ORDER"
                :key="p"
                type="button"
                class="dropdown-item"
                @click="form.priority = p; prioOpen = false"
              >
                <span class="pill prio-pill" :class="priorityToneMap[p]">
                  <span class="prio-icon" v-html="defaultPriorityIcon(p)"></span>{{ wt(`priority.${p}` as WidgetKey) }}
                </span>
              </button>
            </div>
          </div>

          <!-- Issue type, beside the priority. Options and colours come from the organisation's own
               config, so the panel offers exactly what the tracker does. -->
          <template v-if="types.length">
            <span class="prop-label wp-prop-label-2">{{ wt('form.type') }}</span>
            <div class="prop-value wp-dd">
              <button type="button" class="pill pill-lg" :style="typeStyle(form.type)" @click.stop="typeOpen = !typeOpen">
                <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="defaultTypeIcon(form.type)"></svg>
                {{ typeLabel(form.type) }}
                <svg class="chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12"><path d="m6 9 6 6 6-6"/></svg>
              </button>
              <div v-if="typeOpen" class="wp-dd-menu">
                <button
                  v-for="ty in types"
                  :key="ty.key"
                  type="button"
                  class="dropdown-item"
                  @click="form.type = ty.key; typeOpen = false"
                >
                  <span class="pill" :style="typeStyle(ty.key)">
                    <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="defaultTypeIcon(ty.key)"></svg>{{ ty.label }}
                  </span>
                </button>
              </div>
            </div>
          </template>
        </div>

        <div class="wp-shot">
          <div class="wp-shot-head">
            <span class="wp-label">{{ wt('form.attachments') }}</span>
            <div class="wp-shot-actions">
              <button type="button" class="btn-mini" :disabled="capturing || full" @click="recapture('region')">{{ wt('form.screenshot.region') }}</button>
              <button type="button" class="btn-mini" :disabled="capturing || full" @click="recapture('full')">{{ wt('form.screenshot.full') }}</button>
              <button type="button" class="btn-mini" :disabled="full" @click="fileInput?.click()">{{ wt('form.file.add') }}</button>
            </div>
          </div>
          <input ref="fileInput" type="file" multiple class="wp-file-input" @change="onPick" />
          <p v-if="shotFailed" class="wp-err">{{ wt('form.screenshot.failed') }}</p>
          <p v-if="fileError" class="wp-err">{{ fileError }}</p>
          <p v-if="!shots.length" class="wp-sub">{{ wt('form.screenshot.none') }}</p>
          <ul v-else class="wp-shot-list">
            <li v-for="(shot, i) in shots" :key="shot.file.name + i" class="wp-shot-item">
              <img
                v-if="shot.isImage"
                :src="shot.url"
                class="wp-shot-img is-editable"
                :title="wt('editor.open')"
                alt=""
                @click="editing = { index: i, file: shot.file }"
              />
              <span v-else class="wp-file-row">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                {{ shot.file.name }}
              </span>
              <span class="wp-shot-tools">
                <button
                  v-if="shot.isImage"
                  type="button"
                  class="modal-close wp-shot-tool"
                  :title="wt('editor.open')"
                  :aria-label="wt('editor.open')"
                  @click="editing = { index: i, file: shot.file }"
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
                </button>
                <button
                  type="button"
                  class="modal-close wp-shot-tool is-danger"
                  :title="wt('form.screenshot.drop')"
                  :aria-label="wt('form.screenshot.drop')"
                  @click="dropShot(i)"
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>
                </button>
              </span>
            </li>
          </ul>
        </div>

          <p class="wp-meta">{{ wt('form.page') }} · {{ shortUrl }}</p>
          <p v-if="formError" class="wp-err">{{ formError }}</p>
      </div>

      <footer class="modal-footer">
        <button type="button" class="btn btn-ghost" @click="cancelForm">{{ wt('form.cancel') }}</button>
        <button type="button" class="btn btn-primary" :disabled="submitting" @click="submit">
          {{ wt('form.submit') }}
        </button>
      </footer>
    </section>

    <!-- detail -->
    <!-- Same skeleton as the tracker's detail panel: a bordered header of chips, a scrolling body,
         and the actions pinned below it. The classes are the app's own (main.scss, .it-shell). -->
    <section v-else-if="screen === 'detail'" key="detail" class="wp-body wp-detail">
      <LoadingInline v-if="detailLoading" block class="wp-detail-loading" :label="wt('loading')" />
      <template v-else-if="detail">
        <div class="dp-header">
          <div class="dp-header-left">
            <span class="pill pill-sm" :class="stateChip(detail).tone" :style="chipStyle(stateChip(detail))">
              <span class="pill-dot" :class="stateChip(detail).tone" :style="chipDotStyle(stateChip(detail))"></span>{{ stateChip(detail).label }}
            </span>
            <span v-if="detail.type" class="pill pill-sm" :style="typeStyle(detail.type)">
              <svg class="pill-cat-icon" viewBox="0 0 24 24" v-html="defaultTypeIcon(detail.type)"></svg>{{ typeLabel(detail.type) }}
            </span>
          </div>
          <div class="dp-header-actions">
            <span class="dp-code">{{ detail.code }}</span>
          </div>
        </div>

        <div class="dp-body">
          <p v-if="attachmentFailed" class="wp-err">{{ wt('created.attachment_failed') }}</p>
          <h2 class="dp-title">{{ detail.title }}</h2>
          <p v-if="detail.widget?.pageUrl" class="wp-meta wp-detail-page">{{ wt('form.page') }} · {{ detail.widget.pageUrl }}</p>
          <div class="markup-body wp-desc" v-html="descHtml"></div>

          <!-- Thumbnails: the picture already sits in the body where it belongs, so the attachment
               list is just a way to reach the full file. The rule separates it from the text the
               same way the comments below are separated. -->
          <div v-if="imageAttachments.length || fileAttachments.length" class="wp-attach">
            <div v-if="imageAttachments.length" class="wp-thumbs">
              <a v-for="a in imageAttachments" :key="a.id" :href="a.url || '#'" target="_blank" rel="noreferrer">
                <img :src="a.url || ''" :alt="a.fileName" class="wp-thumb" />
              </a>
            </div>
            <div v-if="fileAttachments.length" class="wp-shots">
              <a v-for="a in fileAttachments" :key="a.id" :href="a.url || '#'" target="_blank" rel="noreferrer" class="btn-mini">{{ a.fileName }}</a>
            </div>
          </div>

          <div class="wp-comments-head">
            <span class="section-title">{{ wt('detail.comments') }}</span>
            <span class="card-count">{{ comments.length }}</span>
          </div>
          <ul v-if="comments.length" class="wp-comments">
            <li v-for="c in comments" :key="c.id" class="wp-comment">
              <span class="avatar wp-avatar">{{ (c.userName || '?').charAt(0) }}</span>
              <div class="wp-comment-body">
                <span class="wp-meta">{{ c.userName }}<template v-if="c.importedMarker"> ({{ wt('comments.imported') }})</template> · {{ shortDate(c.createdAt) }}</span>
                <div class="markup-body" v-html="commentHtml(c.content)"></div>
              </div>
            </li>
          </ul>
        </div>

        <div class="wp-comment-row">
          <textarea
            v-model="commentDraft"
            class="field wp-comment-input"
            rows="1"
            :placeholder="wt('detail.comment.placeholder')"
            @keydown.ctrl.enter="submitComment"
            @keydown.meta.enter="submitComment"
          />
          <button type="button" class="btn btn-primary" :disabled="commenting || !commentDraft.trim()" @click="submitComment">
            {{ wt('detail.comment.submit') }}
          </button>
        </div>

        <footer v-if="canOpenAgent" class="modal-footer">
          <button type="button" class="btn btn-ghost btn-sm" @click="openAgent">{{ wt('detail.agent') }}</button>
        </footer>
      </template>
    </section>

    <p v-if="fatalError" class="wp-err wp-body">{{ fatalError }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, h, nextTick, onMounted, ref, watch } from 'vue'
import { wt, setWidgetLocale, type WidgetKey } from './i18n'
import {
  widgetApi, readSession, writeSession, WidgetApiError,
  type WidgetConfig, type PageIssue, type IssueDetail, type IssueComment, type WidgetSession,
} from './api'
import { isWidgetMessage, type PageContext } from './protocol'
import LoadingInline from '@/components/LoadingInline.vue'
import ShotEditor from './ShotEditor.vue'
import { renderMarkup } from '@/utils/jiraMarkup'
import { PRIORITY_ORDER, priorityToneMap, defaultPriorityIcon } from '@/utils/priority'
// The editor is the heaviest thing the panel can load (tiptap and friends), and it is only needed
// on the form. Loading it with the panel meant every open — including one that just reads the
// list — paid for it.
// Loaded on demand, so its arrival is something the reporter can see — and something that can fail
// on a bad connection. A failure is not a dead form: the body falls back to a plain textarea, which
// the server accepts just as happily.
const editorFailed = ref(false)
const RichEditor = defineAsyncComponent({
  loader: () => import('@/components/RichEditor.vue'),
  loadingComponent: () => h(LoadingInline, { block: true, label: wt('form.editorLoading') }),
  delay: 120,
  timeout: 20000,
  onError: (_err, _retry, fail) => {
    editorFailed.value = true
    fail()
  },
})
import { defaultTypeIcon } from '@/utils/issue'

const STATUS_TONE: Record<string, string> = {
  triage: 'warning', backlog: '', planned: 'primary', in_progress: 'primary',
  review: 'warning', done: 'success', blocked: 'danger',
}
const DONE_STATUS = 'done'
const SEEN_KEY = 'it-widget-seen'

const key = new URLSearchParams(location.search).get('key') || ''

const hostOrigin = ref('')
/** Whether the loader can hand this page to an agent: the desktop bridge, or the relay deep link
 *  (RLY-3-9). The loader decides — the panel only draws the button. A loader older than this panel
 *  sends no `agent`, so `desktop` stands in for it. */
const canOpenAgent = ref(false)
const ready = ref(false)
const blocked = ref(false)
const config = ref<WidgetConfig | null>(null)
const session = ref<WidgetSession | null>(readSession())
const context = ref<PageContext | null>(null)

const screen = ref<'list' | 'form' | 'detail'>('list')
const loading = ref(false)
// False until the list has actually answered once, so the empty state cannot flash before the
// first response arrives.
const listLoaded = ref(false)
// Issues on this page this browser has not looked at, or has looked at and which have moved since.
const unread = ref(0)
const detailLoading = ref(false)
const issues = ref<PageIssue[]>([])
const detail = ref<IssueDetail | null>(null)
const comments = ref<IssueComment[]>([])
const fixedNotice = ref('')
const fatalError = ref('')
const attachmentFailed = ref(false)

const form = ref({ title: '', description: '', priority: 'medium' as (typeof PRIORITY_ORDER)[number], type: '' })
const formError = ref('')
const submitting = ref(false)
const prioOpen = ref(false)
const typeOpen = ref(false)
const editorRef = ref<InstanceType<typeof RichEditor> | null>(null)
const capturing = ref(false)
// Several attachments per report: a bug is often "this list, and then this dialog", and sometimes a
// log file. Screenshots and picked files live in one list — they are the same thing to the server.
const MAX_SHOTS = 5
interface Attachment {
  file: File
  /** Object URL for the preview; images only. */
  url: string
  isImage: boolean
  /** Screenshots go into the body as they are taken; picked files do not. */
  inserted: boolean
  bodyUrl?: string
}
const shots = ref<Attachment[]>([])
// A capture that came back empty. Cleared as soon as another is attempted, so it reads as feedback
// on the last attempt rather than a permanent state.
const shotFailed = ref(false)
const fileError = ref('')
const dragOver = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
// Matches the server's own per-file cap for a widget attachment.
const MAX_FILE_BYTES = 5 * 1024 * 1024
const full = computed(() => shots.value.length >= MAX_SHOTS)
// The screenshot currently open for markup, and where it sits in the list.
const editing = ref<{ index: number; file: File } | null>(null)
// The editor needs the window; the panel gives it back on the way out.
watch(editing, (now) => {
  toLoader({ it: 1, type: 'expand', payload: { on: !!now } })
  if (!now) lastReportedHeight = 0
})

// The edited image replaces the original in the list and in the body. The body's copy is the one
// the reporter is writing about, so leaving the unmarked version there would defeat the markup.
function onEdited(file: File) {
  const at = editing.value?.index
  editing.value = null
  if (at === undefined) return
  const previous = shots.value[at]
  if (!previous) return
  if (previous.url) URL.revokeObjectURL(previous.url)
  if (previous.bodyUrl) editorRef.value?.removeLocalImage(previous.bodyUrl)
  const next: Attachment = { file, url: URL.createObjectURL(file), isImage: true, inserted: false }
  shots.value = shots.value.map((s, i) => (i === at ? next : s))
  void nextTick(insertPendingShots)
}
const commentDraft = ref('')
const commenting = ref(false)
const loginPending = ref(false)
const signingOut = ref(false)
const avatarOk = ref(true)
// Same two marks the tracker's avatars carry: the member's colour behind the initial and a 2px ring
// in their team's colour. Inline because both values come from the session, not from the theme.
const avatarStyle = computed(() => ({
  background: session.value?.userColor || undefined,
  boxShadow: session.value?.teamColor ? `0 0 0 2px ${session.value.teamColor}` : undefined,
}))
const loginFailed = ref(false)

const types = computed(() => config.value?.types || [])
const statuses = computed(() => config.value?.statuses || [])
const resolutions = computed(() => config.value?.resolutions || [])

// A closed issue is described by how it ended, not by the stage it stopped at — so the resolution
// wins when there is one, and the status is the fallback. Both are org config, so the label and the
// colour come from there; showing `wont_fix` was the key leaking through.
function stateChip(issue: { status: string | null; resolution: string | null }) {
  const resolution = issue.resolution
    ? resolutions.value.find(r => r.key === issue.resolution)
    : null
  if (issue.resolution) {
    return {
      label: resolution?.label || issue.resolution,
      color: resolution?.color || null,
      tone: '',
    }
  }
  const status = statuses.value.find(o => o.key === issue.status)
  return {
    label: status?.label || statusLabel(issue.status),
    color: status?.color || null,
    tone: statusTone(issue.status),
  }
}
// An org colour wins over the built-in tone class, matching how the tracker paints these.
const chipStyle = (chip: { color: string | null }): Record<string, string> =>
  (chip.color ? { background: `${chip.color}18`, color: chip.color } : {})
const chipDotStyle = (chip: { color: string | null }): Record<string, string> =>
  (chip.color ? { background: chip.color } : {})
function typeLabel(key: string) {
  return types.value.find(t => t.key === key)?.label || key
}
// The org's own colour, in the same tint the tracker uses for a type pill.
function typeStyle(key: string) {
  const color = types.value.find(t => t.key === key)?.color
  return color ? { background: `${color}18`, color } : {}
}

// The integration's default, when it names one this panel knows about.
function defaultType(): string {
  const wanted = config.value?.defaults?.type
  const list = config.value?.types || []
  return list.some(t => t.key === wanted) ? String(wanted) : (list[0]?.key || '')
}

function defaultPriority(): (typeof PRIORITY_ORDER)[number] {
  const wanted = config.value?.defaults?.priority
  return (PRIORITY_ORDER as readonly string[]).includes(wanted || '')
    ? wanted as (typeof PRIORITY_ORDER)[number]
    : 'medium'
}

// One place decides what the panel is busy with, so every wait looks the same.
const busyLabel = computed(() => {
  if (capturing.value) return wt('form.screenshot.capturing')
  if (submitting.value) return wt('form.submitting')
  if (commenting.value) return wt('detail.comment.submitting')
  return ''
})

const headerTitle = computed(() => {
  if (screen.value === 'form') return wt('list.new')
  if (screen.value === 'detail') return detail.value?.code || wt('title')
  return config.value?.projectName || wt('title')
})
const shortUrl = computed(() => {
  const url = context.value?.url || ''
  try { const u = new URL(url); return `${u.host}${u.pathname}` } catch { return url }
})
// /:orgSlug/issue/:code is the tracker's shareable route: it honours the viewer's issue-view mode
// and opens the right organization. `/issues/<code>` — what this used to build — is not a route at
// all; `/issues` is the list, so the code was dropped and the link landed on the wrong screen.
const trackerIssueUrl = computed(() => {
  if (!detail.value) return '#'
  const slug = config.value?.orgSlug
  return slug
    ? `${location.origin}/${slug}/issue/${detail.value.code}`
    : `${location.origin}/issue/${detail.value.code}`
})
// The same renderer the tracker uses for issue bodies, so the context table the server appends looks
// here exactly as it does in the app.
const descHtml = computed(() => renderMarkup(detail.value?.description || ''))
const commentHtml = (text: string) => renderMarkup(text || '')
const isImage = (a: { contentType: string | null }) => (a.contentType || '').startsWith('image/')
const imageAttachments = computed(() => (detail.value?.attachments || []).filter(a => a.url && isImage(a)))
const fileAttachments = computed(() => (detail.value?.attachments || []).filter(a => !a.url || !isImage(a)))

function shortDate(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()}`
}

// Today, then days ago for a week, then the date. A week is about as far as "3일 전" stays easier to
// read than the date itself.
function relativeDate(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const days = Math.round((startOf(new Date()) - startOf(d)) / 86400000)
  if (days <= 0) return wt('date.today')
  if (days < 7) return wt('date.daysAgo', { n: days })
  return shortDate(iso)
}

// A finished issue is dated by when it finished; an open one by when it was raised.
const rowDate = (issue: { resolution: string | null; createdAt: string | null; updatedAt: string | null }) =>
  relativeDate(issue.resolution ? issue.updatedAt : issue.createdAt)
function statusLabel(status: string | null) {
  return status ? wt(`status.${status}` as WidgetKey) : '—'
}
function statusTone(status: string | null) {
  return STATUS_TONE[status || ''] ?? ''
}

// ── loader bridge ──

function toLoader(message: unknown) {
  parent.postMessage(message, hostOrigin.value || '*')
}
function close() { toLoader({ it: 1, type: 'close' }) }
function recapture(mode: 'full' | 'region') {
  shotFailed.value = false
  capturing.value = true
  toLoader({ it: 1, type: 'recapture', payload: { mode } })
}
function openAgent() {
  toLoader({ it: 1, type: 'open-agent', payload: { issueCode: detail.value?.code } })
}
function publishBadge() {
  toLoader({ it: 1, type: 'badge', payload: { count: unread.value, dot: false } })
}

window.addEventListener('message', (event: MessageEvent) => {
  if (!isWidgetMessage(event.data)) return
  const { type, payload } = event.data as { type: string; payload: Record<string, unknown> }

  if (type === 'hello') {
    // The first message decides everything: the panel renders only for an origin the server has
    // confirmed is on this integration's allowlist.
    hostOrigin.value = String(payload.hostOrigin || event.origin)
    canOpenAgent.value = payload.agent === undefined ? !!payload.desktop : !!payload.agent
    void boot()
    return
  }
  // Every later message must come from the origin that introduced itself.
  if (!hostOrigin.value || event.origin !== hostOrigin.value) return

  if (type === 'context') {
    context.value = payload as unknown as PageContext
  } else if (type === 'screenshot') {
    capturing.value = false
    // A failed capture sends null; a cancelled one sends nothing at all.
    const blob = (payload.blob as Blob | null) || null
    shotFailed.value = !blob
    addShot(blob)
  } else if (type === 'capture-cancelled') {
    capturing.value = false
  } else if (type === 'open') {
    // Joins the in-flight load when there is one; the watcher covers the rest.
    void loadIssues()
  }
})

// ── boot ──

async function boot() {
  try {
    const cfg = await widgetApi.config(key, hostOrigin.value)
    config.value = cfg
    setWidgetLocale(cfg.locale)
    if (!cfg.originAllowed) { blocked.value = true; ready.value = true; return }
    form.value.priority = defaultPriority()
    form.value.type = defaultType()
    ready.value = true
  } catch {
    blocked.value = true
    ready.value = true
  }
}

// One place loads the list, called from three (config settled, session arrived, context arrived or
// changed, panel opened). Two things it has to get right:
//
//   - Opening the panel while the first load is still in flight must not leave "no issues" on
//     screen. The request is keyed by page URL, so a second caller joins the one already running
//     instead of starting another that resolves into the same state.
//   - A stale response must not overwrite a newer one, so each run carries a sequence number.
let inFlightUrl: string | null = null
let loadedUrl = ''
let loadSeq = 0

async function loadIssues() {
  const url = context.value?.url
  if (!url || !session.value || !ready.value) return
  if (inFlightUrl === url) return
  inFlightUrl = url
  loading.value = true
  fatalError.value = ''
  const seq = ++loadSeq
  const firstLoad = !loadedUrl
  try {
    const { items } = await widgetApi.pageIssues(key, hostOrigin.value, url)
    if (seq !== loadSeq) return
    issues.value = items
    detectFixed(items)
    unread.value = countUnread(items)
    loadedUrl = url
    listLoaded.value = true
    // Only the first load picks the screen. Doing it on every refresh would pull the user off the
    // list mid-read.
    if (firstLoad && !items.length && screen.value === 'list') screen.value = 'form'
    publishBadge()
  } catch (e) {
    if (seq !== loadSeq) return
    if (e instanceof WidgetApiError && e.status === 401) signOut()
    else fatalError.value = wt('error.generic')
  } finally {
    if (inFlightUrl === url) inFlightUrl = null
    if (seq === loadSeq) loading.value = false
  }
}

// What this browser has already looked at: issue id → the status it had when it was opened.
// Kept here rather than on the server, which has no business tracking who read what.
type SeenMap = Record<string, string>

function readSeen(): SeenMap {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') as SeenMap } catch { return {} }
}

// Reactive copy, because each row draws its own unread badge from it.
const seenMap = ref<SeenMap>(readSeen())

/** null when the row has been seen as it stands; otherwise why it is worth a second look. */
function unreadKind(issue: { id: string; status: string | null }): 'new' | 'updated' | null {
  const seen = seenMap.value[issue.id]
  if (seen === undefined) return 'new'
  return seen === (issue.status || '') ? null : 'updated'
}
function writeSeen(map: SeenMap) {
  try { localStorage.setItem(SEEN_KEY, JSON.stringify(map)) } catch { /* storage disabled */ }
}

// Opening an issue is what marks it read — not merely having the list on screen, which would clear
// the badge before the user had looked at anything.
function markSeen(issue: { id: string; status: string | null }) {
  seenMap.value = { ...seenMap.value, [issue.id]: issue.status || '' }
  writeSeen(seenMap.value)
  unread.value = countUnread(issues.value)
}

// Never opened, or opened and since changed. That is the number worth putting on the button.
function countUnread(items: PageIssue[]) {
  return items.filter(i => unreadKind(i) !== null).length
}

// "The bug you reported was fixed" — against what this browser last saw when it opened the issue.
function detectFixed(items: PageIssue[]) {
  const seen = seenMap.value
  const changed = items.find(i => i.status === DONE_STATUS && seen[i.id] !== undefined && seen[i.id] !== DONE_STATUS)
  fixedNotice.value = changed?.code || ''
}

// ── sign in ──

function signIn() {
  loginFailed.value = false
  loginPending.value = true
  const url = `${location.origin}/widget/authorize?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(hostOrigin.value)}`
  const popup = window.open(url, 'it-widget-login', 'width=460,height=640')
  if (!popup) { loginPending.value = false; loginFailed.value = true; return }

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== location.origin) return
    const data = event.data as { it?: number; type?: string; payload?: WidgetSession }
    if (data?.it !== 1 || data.type !== 'widget-session' || !data.payload?.token) return
    window.removeEventListener('message', onMessage)
    loginPending.value = false
    session.value = data.payload
    writeSession(data.payload)
  }
  window.addEventListener('message', onMessage)
}

// The session is a real API token, so signing out revokes it rather than only forgetting it —
// otherwise a working credential for the previous account stays in the tracker's token list. The
// local side is cleared either way: a revoke that fails must not leave the panel stuck signed in.
async function signOut() {
  signingOut.value = true
  try {
    await widgetApi.signOut(hostOrigin.value)
  } catch (err) {
    console.warn('[it-widget] 로그아웃 요청 실패', err)
  } finally {
    signingOut.value = false
    session.value = null
    writeSession(null)
    issues.value = []
    loadedUrl = ''
    listLoaded.value = false
    unread.value = 0
    screen.value = 'list'
  }
}

// ── screenshot ──

function addShot(blob: Blob | null) {
  if (!blob || shots.value.length >= MAX_SHOTS) return
  const file = new File([blob], `screenshot-${shots.value.length + 1}.png`, { type: blob.type || 'image/png' })
  shots.value = [...shots.value, { file, url: URL.createObjectURL(blob), isImage: true, inserted: false }]
  void nextTick(insertPendingShots)
}

// Files the reporter picked or dropped. They are attached but not pushed into the body — a log file
// has nothing to show there, and an image they chose belongs where they put it, not appended.
function addFiles(list: FileList | File[] | null) {
  if (!list) return
  for (const file of Array.from(list)) {
    if (shots.value.length >= MAX_SHOTS) break
    if (file.size > MAX_FILE_BYTES) { fileError.value = wt('form.file.tooBig', { name: file.name }); continue }
    const isImage = file.type.startsWith('image/')
    shots.value = [...shots.value, {
      file,
      url: isImage ? URL.createObjectURL(file) : '',
      isImage,
      inserted: true,
    }]
  }
}

function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  addFiles(input.files)
  // Cleared so picking the same file twice in a row still fires change.
  input.value = ''
}

function onDrop(e: DragEvent) {
  dragOver.value = false
  addFiles(e.dataTransfer?.files || null)
}

// Into the body while the report is being written, not after it is filed: the picture is what the
// description is about, and the writer needs it in front of them to write next to it. This is the
// path a pasted image takes, so flushImages() at submit swaps the blob for the stored URL.
//
// The panel takes a shot when it opens, which may be on the list screen — there is no editor then,
// so anything still waiting is inserted when the form appears.
function insertPendingShots() {
  const editor = editorRef.value
  if (!editor) return
  shots.value.forEach((shot, i) => {
    if (shot.inserted) return
    // Appended, never at the selection: the editor is not focused while a shot is being taken.
    const [bodyUrl] = editor.insertLocalImages([shot.file], { at: 'end' })
    shot.inserted = true
    shot.bodyUrl = bodyUrl
  })
}
function dropShot(index: number) {
  const gone = shots.value[index]
  if (!gone) return
  // The list and the body show the same screenshot, so removing it in one place removes it in both.
  if (gone.bodyUrl) editorRef.value?.removeLocalImage(gone.bodyUrl)
  if (gone.url) URL.revokeObjectURL(gone.url)
  shots.value = shots.value.filter((_, i) => i !== index)
}
function clearShots() {
  for (const s of shots.value) if (s.url) URL.revokeObjectURL(s.url)
  shots.value = []
  fileError.value = ''
}

// ── create ──

// Pasted images go up with the widget's own token, through the widget's mirror of the app's
// editor-image endpoint.
async function uploadEditorImage(file: File) {
  return widgetApi.editorImage(key, hostOrigin.value, file.name, file.type)
}

// A cancelled report is discarded, not parked. Coming back to a form still holding the last
// attempt's title and screenshots — possibly taken on a different page — reads as a bug, and the
// draft was never asked for.
function resetForm() {
  form.value = { title: '', description: '', priority: defaultPriority(), type: defaultType() }
  clearShots()
  shotFailed.value = false
  formError.value = ''
}

function cancelForm() {
  resetForm()
  if (issues.value.length) screen.value = 'list'
  else close()
}

async function submit() {
  formError.value = ''
  if (!form.value.title.trim()) { formError.value = wt('form.title_required'); return }
  if (!context.value) return
  submitting.value = true
  try {
    // Commits any pasted image to storage and rewrites the blob: URLs in the body first — otherwise
    // the report would carry links that die with this page.
    await editorRef.value?.flushImages()
    const body = new FormData()
    body.set('key', key)
    body.set('origin', hostOrigin.value)
    body.set('title', form.value.title.trim())
    body.set('description', form.value.description.trim())
    body.set('priority', form.value.priority)
    if (form.value.type) body.set('type', form.value.type)
    body.set('pageUrl', context.value.url)
    body.set('pageTitle', context.value.title)
    body.set('viewport', context.value.viewport)
    body.set('ua', context.value.ua)
    if (context.value.extra) body.set('extra', JSON.stringify(context.value.extra))
    shots.value.forEach(s => body.append('file', s.file, s.file.name))

    const created = await widgetApi.createIssue(body, hostOrigin.value)
    attachmentFailed.value = created.attachmentFailed
    resetForm()
    await openIssue(created.code)
    loadedUrl = ''
    await loadIssues()
  } catch (e) {
    formError.value = e instanceof WidgetApiError ? e.message : wt('error.generic')
  } finally {
    submitting.value = false
  }
}

// ── detail ──

async function openIssue(code: string) {
  screen.value = 'detail'
  detailLoading.value = true
  detail.value = null
  comments.value = []
  try {
    const [issue, commentList] = await Promise.all([
      widgetApi.issue(key, hostOrigin.value, code),
      widgetApi.comments(key, hostOrigin.value, code),
    ])
    detail.value = issue
    comments.value = commentList.items
    markSeen(issue)
    publishBadge()
  } catch {
    fatalError.value = wt('error.generic')
  } finally {
    detailLoading.value = false
  }
}

async function submitComment() {
  const content = commentDraft.value.trim()
  if (!content || !detail.value || commenting.value) return
  commenting.value = true
  try {
    const created = await widgetApi.addComment(key, hostOrigin.value, detail.value.code, content)
    comments.value = [...comments.value, created]
    commentDraft.value = ''
  } catch {
    fatalError.value = wt('error.generic')
  } finally {
    commenting.value = false
  }
}

function back() {
  attachmentFailed.value = false
  screen.value = issues.value.length ? 'list' : 'form'
}

// ── size reporting ──
//
// The iframe is a fixed box on the host page; only the panel knows how tall its content is.
//
// Nothing is reported while a screen is still fetching. Otherwise moving from the list to an issue
// collapses the panel to the height of a spinner and then springs back out when the body arrives —
// the size should travel from where it is to where it is going, not via zero.
let lastReportedHeight = 0
let measuring = false

// The height the iframe should have — measured with the panel's own cap lifted.
//
// `.wp` is capped at 100vh, and inside an iframe 100vh *is* the iframe. Measuring through that cap
// makes the reading depend on the answer: a shorter iframe means a shorter viewport, which means a
// shorter measurement, which shortens the iframe again. The panel walked itself down to one row
// that way. Lift the cap for the measurement, take the content's natural height, put it back — the
// number then describes the content and nothing else. The iframe's own max-height is what actually
// limits it, and the panel scrolls inside that.
function naturalHeight(): number {
  const wp = document.querySelector<HTMLElement>('.wp')
  if (!wp) return Math.round(document.body.getBoundingClientRect().height)
  const previous = wp.style.maxHeight
  wp.style.maxHeight = 'none'
  const height = Math.round(wp.getBoundingClientRect().height)
  wp.style.maxHeight = previous
  return height
}

function reportSize() {
  if (detailLoading.value || measuring) return
  measuring = true
  try {
    const height = naturalHeight()
    // A pixel of difference is measurement noise, not a layout change; reacting to it is how a
    // feedback loop starts. The observer also fires repeatedly while a screen renders.
    if (Math.abs(height - lastReportedHeight) <= 1) return
    lastReportedHeight = height
    toLoader({ it: 1, type: 'resize', payload: { height } })
  } finally {
    measuring = false
  }
}

onMounted(() => {
  toLoader({ it: 1, type: 'ready', payload: { version: __APP_VERSION__ } })
  new ResizeObserver(reportSize).observe(document.body)
  document.addEventListener('click', (e) => {
    if ((e.target as Element)?.closest?.('.wp-dd')) return
    prioOpen.value = false
    typeOpen.value = false
  })
})
// Everything the list depends on. Whichever arrives last starts the load; the guard above keeps it
// to one request.
// The form just appeared: anything captured earlier goes into the body. Nothing is captured on the
// way in — a screenshot is taken when the reporter asks for one, on the screen they mean, not
// whatever happened to be behind the panel when it opened.
watch(screen, (now) => {
  if (now !== 'form') return
  void nextTick(insertPendingShots)
})

watch(
  [() => context.value?.url, session, ready],
  () => { void loadIssues() },
  { immediate: true },
)

// `session` and `ready` are in here because the panel cannot grow its way out of a bad first
// measurement: .wp is capped at the iframe's own height, so when the login screen replaced the boot
// spinner the body did not get taller and the ResizeObserver never fired — the panel stayed spinner
// height with the sign-in button cut off.
watch([screen, session, ready, issues, detail, comments, detailLoading], () => { void nextTick(reportSize) })
</script>

<style scoped lang="scss">
/* Structure only. Every control above uses the app's own shortcuts (btn / field / pill /
   dropdown-item / modal-close / section-title), so the panel picks up the active theme and dark
   mode exactly as the tracker does — see uno.config.ts. */
.wp {
  position: relative;
  display: flex;
  flex-direction: column;
  max-height: 100vh;
  background: var(--neutral-0);
  color: var(--neutral-900);
  border-radius: var(--radius-lg);
  font-size: var(--text-sm);
  overflow: hidden;
}
/* While marking up a screenshot the loader hands the panel the window, but the panel's own height
   is content-driven — without this it would keep the form's height and squash the picture into a
   strip. Fixed rather than 100%: the iframe's viewport is the size to fill, and html/body are left
   alone so ordinary measurement still works on the way back. */
.wp.is-expanded { position: fixed; inset: 0; max-height: none; }
.wp-center { align-items: center; justify-content: center; text-align: center; gap: var(--space-2); padding: var(--space-6); }
.wp-head {
  display: flex; align-items: center; gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--neutral-100);
}
.wp-back { margin-left: calc(var(--space-1) * -1); }
.wp-title { flex: 1; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wp-body { display: flex; flex-direction: column; gap: var(--space-2); padding: var(--space-4); overflow-y: auto; }
/* The editor is the tracker's; only its height is panel-specific. */
.wp-body :deep(.editor-content) { min-height: 120px; max-height: 220px; }
.wp-h { font-size: var(--text-md); font-weight: 600; margin: 0; }
.wp-sub { color: var(--neutral-600); margin: 0; }
.wp-account {
  display: flex; align-items: center; justify-content: space-between; gap: var(--space-2);
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
}
.wp-meta { color: var(--neutral-500); font-size: var(--text-xs); margin: 0; word-break: break-all; }
.wp-code { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); }
.wp-err { color: var(--danger-base); margin: 0; }
.wp-notice {
  margin: 0; padding: var(--space-2) var(--space-3);
  background: var(--primary-50); color: var(--primary-700); border-radius: var(--radius-md);
}
.wp-label { font-size: var(--text-xs); color: var(--neutral-500); }

.wp-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-1); }
.wp-row {
  display: flex; flex-direction: column; gap: var(--space-1); width: 100%;
  padding: var(--space-2) var(--space-3); text-align: left; cursor: pointer;
  background: none; border: 1px solid var(--neutral-100); border-radius: var(--radius-md);
  color: inherit; font: inherit;
  &:hover { background: var(--neutral-25); border-color: var(--neutral-200); }
}
/* The one chip that is about the reader rather than the issue. Red, not the accent colour: primary
   is what every other control uses, so it did not stand out among them. Same red as the count on
   the floating button, so the two read as the same signal. */
.wp-unread {
  background: var(--danger-base);
  color: var(--neutral-0);
  font-weight: 600;
  letter-spacing: .02em;
}
.wp-row-top { display: flex; align-items: center; gap: var(--space-2); width: 100%; }
.wp-row-top .wp-chips { flex: 1; min-width: 0; }
.wp-row-date { margin-left: auto; flex-shrink: 0; }
.wp-row-title {
  font-weight: 500;
  /* One line — the chips above already say what kind of issue it is. */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  width: 100%;
}
.wp-chips { display: flex; align-items: center; gap: var(--space-2); flex-wrap: wrap; }

/* Property row, same shape as the issue form's prop-row. */
.prop-row { display: flex; align-items: center; gap: var(--space-3); min-height: 32px; flex-wrap: wrap; }
.wp-prop-label-2 { margin-left: var(--space-2); }
.prop-label { min-width: 64px; font-size: var(--text-xs); color: var(--neutral-500); }
.prop-value { display: flex; align-items: center; gap: var(--space-2); }
.chevron { opacity: .5; margin-left: 1px; }
.wp-dd-menu .dropdown-item { padding: 4px 6px; }

.wp-dd { position: relative; }
.wp-dd-menu {
  position: absolute; z-index: 10; top: calc(100% + 4px); left: 0; min-width: 140px;
  display: flex; flex-direction: column; gap: 2px; padding: var(--space-1);
  background: var(--neutral-0); border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md); box-shadow: var(--shadow-md);
}

/* Same treatment as the issue form's title field (IssueRegisterModal .title-input). */
.title-input {
  width: 100%;
  font-family: var(--font-display);
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-950);
  letter-spacing: -0.01em;
  line-height: 1.3;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  outline: none;
  padding: 8px 12px;
  transition: border-color .1s, box-shadow .1s;

  &::placeholder { color: var(--neutral-300); }
  &:hover { border-color: var(--neutral-300); }
  &:focus { border-color: var(--primary-400); box-shadow: 0 0 0 2px var(--primary-50); }
}

.wp-textarea { height: auto; padding: var(--space-2) var(--space-3); resize: vertical; line-height: 1.5; }
.wp-editor-fallback { min-height: 120px; }
.wp-desc { font-size: var(--text-sm); }
.wp-detail .wp-shots { margin-top: var(--space-2); }

.wp-shot { display: flex; flex-direction: column; gap: var(--space-1); }
.wp-shot-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-2); }
.wp-file-input { display: none; }
.wp-file-row {
  display: flex; align-items: center; gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--neutral-200); border-radius: var(--radius-md);
  font-size: var(--text-sm); color: var(--neutral-700);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.wp-drop-hint {
  position: absolute; inset: 0; z-index: 5;
  display: flex; align-items: center; justify-content: center;
  background: var(--primary-50); color: var(--primary-700);
  font-size: var(--text-sm); font-weight: 500; pointer-events: none;
  outline: 2px dashed var(--primary-400); outline-offset: -8px;
}
/* Sized to what it holds. As a full-width block, a portrait screenshot left the buttons floating in
   the empty space beside it rather than on the picture. */
.wp-shot-item { position: relative; width: fit-content; max-width: 100%; }
.wp-shot-tools { position: absolute; top: 4px; right: 4px; display: flex; gap: 4px; }
.wp-shot-tool {
  background: var(--neutral-0);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-sm);
  &.is-danger { color: var(--danger-base); }
}
.wp-attach {
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
}
.wp-thumbs { display: flex; flex-wrap: wrap; gap: var(--space-2); }
.wp-attach .wp-shots { margin-top: var(--space-2); }
.wp-thumbs .wp-thumb { width: 72px; height: 72px; object-fit: cover; display: block; }
/* The submit sits with the box it submits — a comment is one line and one button, not a form with a
   footer somewhere below. */
.wp-comment-row { display: flex; align-items: flex-end; gap: var(--space-2); }
/* Starts at the shared field height (h-8) so it lines up with the button beside it, and grows from
   there as the comment does. */
.wp-comment-input { flex: 1; height: auto; min-height: 32px; padding: 5px 10px; resize: vertical; line-height: 1.5; }
.wp-shot-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-2); }
.wp-shot-actions { display: flex; gap: var(--space-1); }
.wp-shot-editor {
  position: absolute; inset: 0; z-index: 20;
  background: var(--neutral-0);
}
.wp-shot-img.is-editable { cursor: zoom-in; }
.wp-shot-img, .wp-thumb {
  max-width: 100%; border: 1px solid var(--neutral-200); border-radius: var(--radius-md);
}
.wp-thumb { max-height: 120px; }
.wp-shots { display: flex; flex-wrap: wrap; gap: var(--space-2); }

/* The detail screen wears the app's panel skeleton, so its own padding comes from .dp-header /
   .dp-body rather than from .wp-body. */
.wp-detail { padding: 0; overflow: hidden; }
.wp-detail-loading { padding: var(--space-4); }
.wp-detail-page { margin-bottom: var(--space-3); }
.wp-detail .wp-comment-row { padding: var(--space-3) var(--space-4); border-top: 1px solid var(--neutral-100); }

/* A rule above the comments, the way every section boundary in the tracker is drawn. */
.wp-comments-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-4);
  padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
}
.wp-comments { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: var(--space-3); }
.wp-comment { display: flex; gap: var(--space-2); }
.wp-comment-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.wp-avatar { width: 24px; height: 24px; font-size: var(--text-xs); background: var(--primary-500); }
.wp-who { display: flex; align-items: center; gap: var(--space-2); min-width: 0; }
.wp-avatar { overflow: hidden; }
.wp-avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wp-who .wp-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* The submit row is the app's .modal-footer (main.scss, .it-shell namespace) — tinted band with a
   top border. It has its own padding, so it is pulled out of the body's to reach both edges. */
.wp-body > .modal-footer {
  margin: 0 calc(var(--space-4) * -1) calc(var(--space-4) * -1);
}

/* The title and the submit row stay put; only what is between them scrolls. Reaching for 등록 should
   not mean scrolling back down past a screenshot. */
.wp-form { position: relative; overflow: hidden; }
.wp-form-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

</style>
