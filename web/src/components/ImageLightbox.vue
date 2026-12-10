<template>
  <Teleport to="body">
    <div v-if="src" class="lightbox-overlay" @mousedown.capture="onPress" @click.self="onBackdropClick" @wheel="onWheel">
      <div class="lightbox-toolbar" @click.stop>
        <span v-if="fileName" class="lightbox-name" :title="fileName">{{ fileName }}</span>
        <template v-if="isImage">
          <button class="lightbox-tb-btn" @click="zoomOut" :title="t('views.imageLightbox.zoomOut')">
            <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('zoom-out')"></svg>
          </button>
          <span class="lightbox-scale">{{ Math.round(scale * 100) }}%</span>
          <button class="lightbox-tb-btn" @click="zoomIn" :title="t('views.imageLightbox.zoomIn')">
            <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('zoom-in')"></svg>
          </button>
          <button class="lightbox-tb-btn" @click="resetZoom" :title="t('views.imageLightbox.resetZoom')">
            <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('rotate-ccw')"></svg>
          </button>
        </template>
        <button v-if="isHtml" class="lightbox-tb-btn lightbox-tb-text" @click="htmlSource = !htmlSource">
          {{ htmlSource ? t('views.imageLightbox.viewRendered') : t('views.imageLightbox.viewSource') }}
        </button>
        <button v-if="fileName" class="lightbox-tb-btn" @click="download" :title="t('views.imageLightbox.download')">
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('download')"></svg>
        </button>
        <button class="lightbox-tb-btn" @click="close" :title="t('views.imageLightbox.close')">&times;</button>
      </div>

      <div v-if="isImage" class="lightbox-stage" @mousedown="onDragStart" @click.self="onBackdropClick">
        <img
          :src="src"
          class="lightbox-img"
          :style="{ transform: `translate(${tx}px, ${ty}px) scale(${scale})`, cursor: scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in' }"
          @click.stop="onImgClick"
          @dblclick.stop="resetZoom"
          draggable="false"
        />
      </div>
      <div v-else-if="isPdf" class="lightbox-stage" @click.self="onBackdropClick">
        <div class="lightbox-frame" @click.stop><iframe :src="src" class="lightbox-iframe" /></div>
      </div>
      <div v-else-if="isHtml && !htmlSource" class="lightbox-stage" @click.self="onBackdropClick">
        <!-- Untrusted upload: sandbox without allow-same-origin gives the document an opaque origin,
             so its scripts can't reach the app's localStorage (jwt-token), cookies or DOM. -->
        <div class="lightbox-frame" @click.stop><iframe :srcdoc="textContent" sandbox="allow-scripts" referrerpolicy="no-referrer" class="lightbox-iframe" /></div>
      </div>
      <div v-else-if="isMarkdown" class="lightbox-stage lightbox-text-stage" @click.self="onBackdropClick">
        <div class="lightbox-md" v-html="mdHtml" @click.stop></div>
      </div>
      <div v-else-if="isText" class="lightbox-stage lightbox-text-stage" @click.self="onBackdropClick">
        <pre class="lightbox-text" @click.stop>{{ textContent }}</pre>
      </div>
      <div v-else-if="isPpt" class="lightbox-stage lightbox-generic" @click.self="onBackdropClick">
        <div class="lightbox-generic-box" @click.stop>
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="42" height="42" v-html="actionIcon('file')"></svg>
          <p>{{ fileName || t('views.imageLightbox.fileFallback') }}</p>
          <p class="lightbox-ppt-note">{{ t('views.imageLightbox.pptInlineUnsupported') }}</p>
          <div class="lightbox-ppt-actions">
            <a class="lightbox-download-btn" :href="officeViewerUrl" target="_blank" rel="noopener noreferrer">{{ t('views.imageLightbox.openInNewTab') }}</a>
            <button class="lightbox-download-btn" @click="download">{{ t('views.imageLightbox.download') }}</button>
          </div>
        </div>
      </div>
      <div v-else-if="isOffice" class="lightbox-stage" @click.self="onBackdropClick">
        <div class="lightbox-frame" @click.stop><iframe :src="officeViewerUrl" class="lightbox-iframe" /></div>
      </div>
      <div v-else class="lightbox-stage lightbox-generic" @click.self="onBackdropClick">
        <div class="lightbox-generic-box" @click.stop>
          <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="42" height="42" v-html="actionIcon('file')"></svg>
          <p>{{ fileName || t('views.imageLightbox.fileFallback') }}</p>
          <button class="lightbox-download-btn" @click="download">{{ t('views.imageLightbox.download') }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { isStandalone } from '@/utils/standalone'
import { computed, ref, watch, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { pushModal, popModal, isTopModal } from '@/utils/modalStack'
import { actionIcon } from '@/utils/uiIcons'
const { t } = useI18n()

const props = defineProps<{ src: string; fileName?: string; contentType?: string }>()
const emit = defineEmits<{ close: [] }>()

// HTML is rendered in a sandboxed iframe (see template); its source view reuses the text <pre>.
const isHtml = computed(() => props.contentType === 'text/html' || (/\.html?$/i.test(props.fileName || '')))
const htmlSource = ref(false)
const isImage = computed(() => {
  if (isHtml.value) return false
  if (props.contentType) return props.contentType.startsWith('image/')
  if (!props.src) return false
  return !props.contentType
})
const isPdf = computed(() => props.contentType === 'application/pdf' || (props.fileName?.toLowerCase().endsWith('.pdf') ?? false))
// Markdown is fetched as text but rendered as HTML; everything else text-like stays raw.
const isMarkdown = computed(() => props.contentType === 'text/markdown' || (/\.(md|markdown)$/i.test(props.fileName || '')))
const isText = computed(() => !isMarkdown.value && (isHtml.value || props.contentType?.startsWith('text/') || (/\.(txt|csv|log)$/i.test(props.fileName || ''))))

// Render text in our own themed <pre> rather than an iframe: a cross-origin iframe
// can't be styled (no theme bg) and Response.text() always decodes as UTF-8 (fixes
// Korean garbling regardless of the stored Content-Type charset).
const textContent = ref('')
const textLoading = ref(false)
watch([() => props.src, () => isText.value || isMarkdown.value], async ([src, needsText]) => {
  textContent.value = ''
  htmlSource.value = false
  if (!src || !needsText) return
  textLoading.value = true
  try {
    const res = await fetch(src)
    textContent.value = await res.text()
  } catch {
    textContent.value = ''
  } finally {
    textLoading.value = false
  }
}, { immediate: true })
// GFM + soft line breaks, same settings as jiraMarkup/AgentChatDialog.
const mdHtml = computed(() => {
  if (!isMarkdown.value || !textContent.value) return ''
  try {
    const raw = marked.parse(textContent.value, { async: false, gfm: true, breaks: true }) as string
    // Attachments are untrusted user uploads — sanitize before v-html to block XSS.
    return DOMPurify.sanitize(raw)
  } catch {
    return ''
  }
})

// Office docs can't render natively; embed via the Microsoft Office Online viewer,
// which fetches the public presigned URL server-side (no upload, no login).
// Embedding PPT/PPTX in an inline iframe has been seen to take the whole tab down when the viewer renders,
// so it's excluded from inline display and opened only in a new tab or as a download (the isPpt branch).
// Not on the Standalone server: Microsoft cannot reach 127.0.0.1, and the file's address has no reason
// to leave the computer. Those files fall through to the download screen.
const isOffice = computed(() => !isStandalone.value && /\.(docx?|xlsx?)$/i.test(props.fileName || ''))
const isPpt = computed(() => !isStandalone.value && /\.pptx?$/i.test(props.fileName || ''))
const officeViewerUrl = computed(() =>
  (isOffice.value || isPpt.value) && props.src ? `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(props.src)}` : '',
)

const scale = ref(1)
const tx = ref(0)
const ty = ref(0)
const dragging = ref(false)
const dragStart = ref({ x: 0, y: 0, tx: 0, ty: 0 })

const reset = () => { scale.value = 1; tx.value = 0; ty.value = 0 }
watch(() => props.src, reset)

const zoomIn = () => { scale.value = Math.min(scale.value * 1.25, 8) }
const zoomOut = () => {
  const next = Math.max(scale.value / 1.25, 0.2)
  scale.value = next
  if (next <= 1) { tx.value = 0; ty.value = 0 }
}
const resetZoom = () => reset()
const onWheel = (e: WheelEvent) => {
  // Only hijack the wheel for image zoom; let text/pdf scroll natively.
  if (!isImage.value) return
  e.preventDefault()
  if (e.deltaY < 0) zoomIn(); else zoomOut()
}
const onImgClick = () => {
  if (scale.value === 1) zoomIn()
}
const onDragStart = (e: MouseEvent) => {
  if (scale.value <= 1) return
  dragging.value = true
  dragStart.value = { x: e.clientX, y: e.clientY, tx: tx.value, ty: ty.value }
  const onMove = (ev: MouseEvent) => {
    tx.value = dragStart.value.tx + (ev.clientX - dragStart.value.x)
    ty.value = dragStart.value.ty + (ev.clientY - dragStart.value.y)
  }
  const onUp = () => {
    dragging.value = false
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
  }
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}

const close = () => { reset(); emit('close') }
// A resize drag that starts on the panel and ends outside it still fires click on the backdrop,
// so only close when the press also started on the backdrop.
let pressTarget: EventTarget | null = null
const onPress = (e: MouseEvent) => { pressTarget = e.target }
const onBackdropClick = (e: MouseEvent) => { if (e.target === pressTarget) close() }

const download = async () => {
  try {
    const res = await fetch(props.src)
    const blob = await res.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = props.fileName || 'download'
    a.click()
    URL.revokeObjectURL(a.href)
  } catch { /* ignore */ }
}

let modalStackId = 0
let registered = false
const onKey = (e: KeyboardEvent) => {
  if (!props.src) return
  if (e.key === 'Escape') {
    if (!isTopModal(modalStackId)) return
    e.stopPropagation()
    close()
  }
  else if (e.key === '+' || e.key === '=') zoomIn()
  else if (e.key === '-') zoomOut()
  else if (e.key === '0') resetZoom()
}
const register = () => {
  if (registered) return
  registered = true
  modalStackId = pushModal()
  window.addEventListener('keydown', onKey)
}
const unregister = () => {
  if (!registered) return
  registered = false
  window.removeEventListener('keydown', onKey)
  popModal(modalStackId)
}
// Callers that mount with src already set via `v-if="src"` (IssueDetailContent) miss registration, because the
// watch isn't immediate — then ESC isn't recognized as reaching the top of modalStack, propagates to the parent
// (the issue modal or page) and closes the issue. So registration covers mount and unmount, not just the watch.
watch(() => props.src, (v) => { if (v) register(); else unregister() })
onMounted(() => { if (props.src) register() })
onUnmounted(unregister)
</script>

<style scoped lang="scss">
.lightbox-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,0.88);
  z-index: 99999;
  display: flex;
  flex-direction: column;
}

.lightbox-toolbar {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: var(--overlay-strong);
  border: 1px solid rgba(255,255,255,0.12);
  border-radius: 999px;
  z-index: 2;
  color: #fff;
  backdrop-filter: blur(6px);
}

.lightbox-name {
  max-width: 320px;
  font-size: var(--text-xs);
  color: rgba(255,255,255,0.85);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 6px;
}

.lightbox-scale {
  font-size: var(--text-xs);
  color: rgba(255,255,255,0.75);
  min-width: 42px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.lightbox-tb-btn {
  width: 30px;
  height: 30px;
  border: none;
  background: rgba(255,255,255,0.08);
  color: #fff;
  border-radius: 50%;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: var(--text-xl);
  line-height: 1;
  transition: background .15s;

  &:hover { background: rgba(255,255,255,0.22); }
}

.lightbox-tb-text {
  width: auto;
  padding: 0 var(--space-3);
  border-radius: 999px;
  font-size: var(--text-xs);
}

.lightbox-stage {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}

.lightbox-img {
  max-width: 90vw;
  max-height: 90vh;
  object-fit: contain;
  border-radius: 8px;
  box-shadow: 0 0 40px rgba(0,0,0,0.5);
  transition: transform .08s linear;
  user-select: none;
  -webkit-user-drag: none;
}

.lightbox-frame {
  width: 90vw;
  height: 90vh;
  min-width: 320px;
  min-height: 200px;
  max-width: 98vw;
  max-height: 94vh;
  overflow: hidden;
  resize: both;
  background: #fff;
  border-radius: 8px;
  box-shadow: 0 0 40px rgba(0,0,0,0.5);
}

.lightbox-iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: none;
}

/* text viewer — themed surface (matches light/dark theme) */
.lightbox-text-stage {
  padding: 64px var(--space-5) var(--space-5);
}

.lightbox-text {
  width: min(900px, 92vw);
  max-height: 86vh;
  min-width: 320px;
  min-height: 120px;
  max-width: 98vw;
  resize: both;
  margin: 0;
  overflow: auto;
  padding: var(--space-5);
  background: var(--neutral-0);
  color: var(--neutral-800);
  border: 1px solid var(--neutral-100);
  border-radius: 8px;
  box-shadow: 0 0 40px rgba(0,0,0,0.5);
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  text-align: left;
}

/* markdown viewer — same themed surface as text, rendered HTML */
.lightbox-md {
  width: min(900px, 92vw);
  max-height: 86vh;
  min-width: 320px;
  min-height: 120px;
  max-width: 98vw;
  resize: both;
  margin: 0;
  overflow: auto;
  padding: var(--space-5);
  background: var(--neutral-0);
  color: var(--neutral-800);
  border: 1px solid var(--neutral-100);
  border-radius: 8px;
  box-shadow: 0 0 40px rgba(0,0,0,0.5);
  font-size: var(--text-sm);
  line-height: 1.7;
  text-align: left;
  word-break: break-word;

  :deep(h1), :deep(h2), :deep(h3), :deep(h4), :deep(h5), :deep(h6) {
    margin: 1.4em 0 0.6em;
    line-height: 1.3;
    color: var(--neutral-900);
    &:first-child { margin-top: 0; }
  }
  :deep(h1) { font-size: 1.6em; border-bottom: 1px solid var(--neutral-100); padding-bottom: 0.3em; }
  :deep(h2) { font-size: 1.35em; border-bottom: 1px solid var(--neutral-100); padding-bottom: 0.3em; }
  :deep(h3) { font-size: 1.15em; }

  :deep(p), :deep(ul), :deep(ol), :deep(blockquote), :deep(table), :deep(pre) { margin: 0 0 1em; }
  :deep(ul), :deep(ol) { padding-left: 1.6em; }
  :deep(li) { margin: 0.2em 0; }

  :deep(a) { color: var(--primary-500); text-decoration: none; &:hover { text-decoration: underline; } }

  :deep(code) {
    font-family: var(--font-mono);
    font-size: 0.9em;
    background: var(--neutral-100);
    padding: 0.15em 0.4em;
    border-radius: var(--radius-sm);
  }
  :deep(pre) {
    background: var(--neutral-50);
    border: 1px solid var(--neutral-100);
    border-radius: var(--radius-md);
    padding: var(--space-3);
    overflow: auto;
    code { background: none; padding: 0; }
  }

  :deep(blockquote) {
    border-left: 3px solid var(--neutral-200);
    padding: 0.2em 1em;
    color: var(--neutral-500);
  }

  :deep(hr) { border: none; border-top: 1px solid var(--neutral-100); margin: 1.5em 0; }

  :deep(table) {
    border-collapse: collapse;
    width: 100%;
    th, td { border: 1px solid var(--neutral-200); padding: 0.4em 0.7em; }
    th { background: var(--neutral-50); font-weight: 600; }
  }

  :deep(img) { max-width: 100%; border-radius: var(--radius-md); }
}

.lightbox-generic-box {
  color: #fff;
  text-align: center;
  padding: 40px 28px;
  background: rgba(255,255,255,0.06);
  border: 1px solid rgba(255,255,255,0.12);
  border-radius: 12px;
  min-width: 260px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;

  p { margin: 0; word-break: break-all; }
}

.lightbox-download-btn {
  padding: 6px 14px;
  background: var(--primary-500);
  color: #fff;
  border: none;
  border-radius: 6px;
  cursor: pointer;
  font-size: var(--text-sm);
  text-decoration: none;
  display: inline-block;

  &:hover { background: var(--primary-600); }
}

.lightbox-ppt-note {
  font-size: var(--text-xs);
  color: rgba(255,255,255,0.7);
  margin: 0;
}

.lightbox-ppt-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  justify-content: center;
}
</style>
