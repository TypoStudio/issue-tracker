<template>
  <div class="mt-2 pt-2 border-t border-x-0 border-b-0 border-solid border-neutral-100">
    <div class="flex items-center justify-between mb-1">
      <button type="button" class="collapsible-header" @click="collapsed = !collapsed">
        <svg class="collapsible-chev" :class="{ 'is-collapsed': collapsed }" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="11" height="11" v-html="actionIcon('chevron-down')"></svg>
        <span class="text-xs font-semibold text-neutral-500 flex items-center gap-1">{{ t('views.fileAttachments.label') }} <span v-if="attachments.length" class="font-mono text-xxs text-neutral-500">{{ attachments.length }}/10</span></span>
      </button>
      <label v-if="editable && attachments.length < 10" class="inline-flex items-center gap-[3px] text-xs font-medium text-primary cursor-pointer px-2 py-0.5 rounded-md transition-colors duration-100 hover:bg-primary-50">
        <input type="file" multiple class="hidden" @change="onFileSelect" :accept="acceptTypes" />
        <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
        {{ t('views.fileAttachments.add') }}
      </label>
    </div>

    <div v-show="!collapsed">
      <div v-if="uploading" class="text-xs text-primary py-1">{{ t('views.fileAttachments.uploading') }}</div>

      <div v-if="attachments.length" class="fa-scroll">
        <div class="flex gap-2 p-1">
          <div v-for="att in attachments" :key="att.id" class="fa-card" @click="preview(att)">
            <!-- image preview -->
            <div v-if="isImage(att.contentType)" class="w-20 h-14 flex items-center justify-center overflow-hidden bg-neutral-50">
              <img :src="thumbUrls[att.id] || ''" :alt="att.fileName" class="w-full h-full object-cover" />
            </div>
            <!-- file icon -->
            <div v-else class="w-20 h-14 flex items-center justify-center overflow-hidden bg-neutral-100">
              <span class="font-mono text-sm font-bold text-neutral-500 uppercase">{{ getExt(att.fileName) }}</span>
            </div>
            <div class="px-1.5 py-1">
              <span class="block text-xxs text-neutral-700 whitespace-nowrap overflow-hidden text-ellipsis leading-[1.3]" :title="att.fileName">{{ att.fileName }}</span>
              <span class="font-mono text-xxs text-neutral-500">{{ formatSize(att.fileSize) }}</span>
            </div>
            <!-- button overlay -->
            <div class="fa-card-actions">
              <button class="fa-card-btn" @click.stop="forceDownload(att)" :title="t('views.fileAttachments.downloadTitle')">
                <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('download')"></svg>
              </button>
              <button v-if="editable" class="fa-card-btn fa-card-btn-del" @click.stop="remove(att.id)" :title="t('common.delete')">
                <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('close')"></svg>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div v-if="!attachments.length && !editable" class="text-xs text-neutral-500">{{ t('views.fileAttachments.empty') }}</div>
    </div>

    <div v-if="error" class="text-xs text-danger mt-1">{{ error }}</div>

    <ImageLightbox :src="previewSrc" :fileName="previewName" :contentType="previewType" @close="closePreview" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import { useIssueStore } from '@/stores/issueStore'
import type { Attachment } from '@/types/issue'
import ImageLightbox from './ImageLightbox.vue'
import { actionIcon } from '@/utils/uiIcons'

const props = defineProps<{
  issueId: string
  attachments: Attachment[]
  projectId?: string
  issueCode?: string
  editable?: boolean
}>()

const issueStore = useIssueStore()
const error = ref('')
const uploading = ref(false)
const collapsed = ref(false)
const thumbUrls = ref<Record<string, string>>({})

const acceptTypes = '.jpg,.jpeg,.png,.gif,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.zip,.csv'

// Per-project upload size limit in bytes, defaulting to 3MB when unset. The server does the authoritative check; this is an up-front block for the sake of UX.
const maxFileBytes = computed(() => {
  const issue = issueStore.issues.find(i => i.id === props.issueId)
  const project = issue ? issueStore.projects.find(p => p.id === issue.projectId) : null
  const mb = project?.maxFileSizeMb && project.maxFileSizeMb > 0 ? project.maxFileSizeMb : 3
  return mb * 1024 * 1024
})

const isImage = (contentType: string) => contentType?.startsWith('image/')

const getExt = (fileName: string) => {
  const ext = fileName.split('.').pop()?.toUpperCase() || '?'
  return ext.length > 4 ? ext.slice(0, 4) : ext
}

const formatSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)}KB`
  return `${(bytes / 1048576).toFixed(1)}MB`
}

const urlHint = () => ({ projectId: props.projectId, code: props.issueCode })

// load image thumbnail URL
const loadThumbs = async () => {
  for (const att of props.attachments) {
    if (isImage(att.contentType) && !thumbUrls.value[att.id]) {
      try {
        const url = await issueStore.getAttachmentUrl(props.issueId, att.id, urlHint())
        // Don't record an empty URL — it would mark the thumbnail as loaded and block retries.
        if (url) thumbUrls.value[att.id] = url
      } catch { /* ignore */ }
    }
  }
}

onMounted(loadThumbs)
watch(() => props.issueId, () => {
  thumbUrls.value = {}
  loadThumbs()
})
watch(() => props.attachments.map(att => att.id).join('|'), loadThumbs)

const onFileSelect = async (e: Event) => {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  if (!files.length) return
  error.value = ''

  const remaining = 10 - props.attachments.length
  if (files.length > remaining) { error.value = t('views.fileAttachments.errors.maxFiles', { n: remaining }); return }
  const oversize = files.find(f => f.size > maxFileBytes.value)
  if (oversize) { error.value = t('views.fileAttachments.errors.fileTooLarge', { name: oversize.name }); return }

  uploading.value = true
  try {
    await issueStore.uploadAttachments(props.issueId, files)
  } catch (err: any) {
    error.value = err.message || t('views.fileAttachments.errors.uploadFailed')
  }
  uploading.value = false
}

const previewSrc = ref('')
const previewName = ref('')
const previewType = ref('')
const closePreview = () => { previewSrc.value = ''; previewName.value = ''; previewType.value = '' }

const preview = async (att: Attachment) => {
  try {
    const url = await issueStore.getAttachmentUrl(props.issueId, att.id, urlHint())
    previewSrc.value = url
    previewName.value = att.fileName
    previewType.value = att.contentType || ''
  } catch (err: any) {
    error.value = err.message || t('views.fileAttachments.errors.openFailed')
  }
}

const forceDownload = async (att: Attachment) => {
  try {
    const url = await issueStore.getAttachmentUrl(props.issueId, att.id, urlHint())
    const res = await fetch(url)
    const blob = await res.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = att.fileName
    a.click()
    URL.revokeObjectURL(a.href)
  } catch (err: any) {
    error.value = err.message || t('views.fileAttachments.errors.downloadFailed')
  }
}

const remove = async (attachmentId: string) => {
  try {
    await issueStore.deleteAttachment(props.issueId, attachmentId)
  } catch (err: any) {
    error.value = err.message || t('views.fileAttachments.errors.deleteFailed')
  }
}
</script>

<style scoped lang="scss">
.collapsible-header {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;

  &:hover .collapsible-chev {
    color: var(--neutral-700);
  }
}

.collapsible-chev {
  color: var(--neutral-400);
  transition: transform 0.15s;
  flex-shrink: 0;

  &.is-collapsed {
    transform: rotate(-90deg);
  }
}

/* horizontal scroll card */
.fa-scroll {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;

  &::-webkit-scrollbar { display: none; }
}

.fa-card {
  position: relative;
  width: 80px;
  flex-shrink: 0;
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  overflow: hidden;
  cursor: pointer;
  transition: border-color .15s, box-shadow .15s;
  background: var(--neutral-0);

  &:hover {
    border-color: var(--primary-400);
    box-shadow: 0 2px 8px rgba(var(--primary-rgb), 0.12);

    .fa-card-actions { opacity: 1; }
  }
}

/* action buttons on hover */
.fa-card-actions {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  gap: 2px;
  padding: 3px;
  opacity: 0;
  transition: opacity .15s;
}

.fa-card-btn {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-sm);
  background: rgba(255,255,255,0.9);
  color: var(--neutral-500);
  cursor: pointer;
  transition: all .1s;

  &:hover { background: var(--neutral-0); color: var(--primary-500); }
  &.fa-card-btn-del:hover { color: var(--danger-base); }
}
</style>
