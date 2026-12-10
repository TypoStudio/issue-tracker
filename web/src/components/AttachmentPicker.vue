<template>
  <div class="fa-pending-wrap">
    <div class="fa-header">
      <span class="fa-label">{{ t('views.issueRegisterModal.label.attachments') }}
        <span v-if="totalFileCount" class="fa-count">{{ totalFileCount }}/{{ maxFiles }}</span>
      </span>
      <label v-if="totalFileCount < maxFiles" class="fa-add-btn">
        <input type="file" multiple class="fa-input" @change="onFileSelect" />
        <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('plus')"></svg>
        {{ t('views.issueRegisterModal.actions.addFile') }}
      </label>
    </div>
    <div v-if="!existingAttachments.length && !pendingFiles.length" class="ui-empty fa-empty">{{ t('views.issueRegisterModal.placeholder.none') }}</div>
    <div v-else class="fa-scroll">
      <div class="fa-cards">
        <!-- existing files -->
        <div v-for="att in existingAttachments" :key="att.id" class="fa-card">
          <div v-if="isImage(att.contentType)" class="fa-thumb">
            <img :src="thumbUrls[att.id] || ''" :alt="att.fileName" />
          </div>
          <div v-else class="fa-thumb fa-thumb-icon">
            <span class="fa-ext">{{ getExt(att.fileName) }}</span>
          </div>
          <div class="fa-card-info">
            <span class="fa-card-name" :title="att.fileName">{{ att.fileName }}</span><span class="fa-card-size">{{ formatFileSize(att.fileSize) }}</span>
          </div>
          <button type="button" class="fa-card-del" @click="markDelete(att.id)">&times;</button>
        </div>
        <!-- new files -->
        <div v-for="(f, i) in pendingFiles" :key="'new-' + i" class="fa-card fa-card-new">
          <div v-if="isImageFile(f)" class="fa-thumb">
            <img :src="pendingThumbs[i] || ''" :alt="f.name" />
          </div>
          <div v-else class="fa-thumb fa-thumb-icon">
            <span class="fa-ext">{{ getExt(f.name) }}</span>
          </div>
          <div class="fa-card-info">
            <span class="fa-card-name" :title="f.name">{{ f.name }}</span><span class="fa-card-size">{{ formatFileSize(f.size) }}</span>
          </div>
          <span class="fa-new-badge">NEW</span>
          <button type="button" class="fa-card-del" @click="pendingFiles.splice(i, 1)">&times;</button>
        </div>
      </div>
    </div>
    <div v-if="error" class="fa-error">{{ error }}</div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
import { useIssueStore } from '@/stores/issueStore'
import type { Attachment } from '@/types/issue'

// Attachment picker shared by the issue form and the CRM ticket form. It only stages the
// selection — the parent uploads pendingFiles / applies deletedIds when the form is saved.
const props = withDefaults(
  defineProps<{
    attachments?: Attachment[]
    issueId?: string
    maxFileMb?: number
    maxFiles?: number
  }>(),
  { attachments: () => [], issueId: '', maxFileMb: 3, maxFiles: 10 }
)

const pendingFiles = defineModel<File[]>('pendingFiles', { required: true })
const deletedIds = defineModel<string[]>('deletedIds', { required: true })

const { t } = useI18n()
const issueStore = useIssueStore()

const error = ref('')
const thumbUrls = ref<Record<string, string>>({})
const pendingThumbs = ref<Record<number, string>>({})
let pendingObjectUrls: string[] = []

const isImage = (contentType: string) => contentType?.startsWith('image/')
const isImageFile = (f: File) => f.type.startsWith('image/')
const getExt = (fileName: string) => {
  const ext = fileName.split('.').pop()?.toUpperCase() || '?'
  return ext.length > 4 ? ext.slice(0, 4) : ext
}
const formatFileSize = (bytes: number) => {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)}KB`
  return `${(bytes / 1048576).toFixed(1)}MB`
}

const existingAttachments = computed(() => props.attachments.filter((a) => !deletedIds.value.includes(a.id)))
const totalFileCount = computed(() => existingAttachments.value.length + pendingFiles.value.length)
const maxFileBytes = computed(() => props.maxFileMb * 1024 * 1024)

// load existing attachment image thumbnails
const loadExistingThumbs = async () => {
  if (!props.issueId) return
  const imgs = props.attachments.filter((att) => isImage(att.contentType) && !thumbUrls.value[att.id])
  await Promise.all(
    imgs.map(async (att) => {
      try {
        thumbUrls.value[att.id] = await issueStore.getAttachmentUrl(props.issueId, att.id)
      } catch {
        /* ignore */
      }
    })
  )
}
onMounted(loadExistingThumbs)

const revokePendingObjectUrls = () => {
  pendingObjectUrls.forEach((url) => URL.revokeObjectURL(url))
  pendingObjectUrls = []
}

// generate image previews for pending files
watch(
  pendingFiles,
  (files) => {
    revokePendingObjectUrls()
    const nextThumbs: Record<number, string> = {}
    files.forEach((f, i) => {
      if (isImageFile(f)) {
        const url = URL.createObjectURL(f)
        pendingObjectUrls.push(url)
        nextThumbs[i] = url
      }
    })
    pendingThumbs.value = nextThumbs
  },
  { deep: true }
)
onUnmounted(revokePendingObjectUrls)

// Shared by the file input and the host form's drag-and-drop. Returns false when the selection was
// rejected (count/size), with the reason left in `error`.
const addFiles = (files: File[]) => {
  error.value = ''
  if (!files.length) return true
  const remaining = props.maxFiles - totalFileCount.value
  if (files.length > remaining) {
    error.value = t('views.issueRegisterModal.errors.maxFiles', { n: remaining })
    return false
  }
  const oversize = files.find((f) => f.size > maxFileBytes.value)
  if (oversize) {
    error.value = t('views.issueRegisterModal.errors.fileTooLarge', { name: oversize.name, mb: props.maxFileMb })
    return false
  }
  pendingFiles.value.push(...files)
  return true
}

const onFileSelect = (e: Event) => {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  addFiles(files)
}

const markDelete = (id: string) => {
  deletedIds.value.push(id)
}

defineExpose({ addFiles })
</script>

<style scoped lang="scss">
/* ── attachment card ── */
.fa-pending-wrap {
  margin: var(--space-2);
}

.fa-header {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: var(--space-2);
  margin-bottom: var(--space-1);
}

.fa-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.fa-count {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
}

.fa-add-btn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: var(--text-xs);
  font-weight: 500;
  color: var(--primary-500);
  cursor: pointer;
  padding: 2px 8px;
  border-radius: var(--radius-md);
  transition: background 0.1s;

  &:hover {
    background: var(--primary-50);
  }
}

.fa-input {
  display: none;
}

.fa-scroll {
  overflow-x: auto;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.fa-cards {
  display: flex;
  gap: var(--space-2);
  padding: var(--space-1) 0;
}

.fa-card {
  position: relative;
  width: 80px;
  flex-shrink: 0;
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-lg);
  overflow: hidden;
  background: var(--neutral-0);

  &:hover {
    border-color: var(--primary-400);

    .fa-card-del {
      opacity: 1;
    }
  }

  &.fa-card-new {
    border-style: dashed;
  }
}

.fa-thumb {
  width: 80px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--neutral-50);

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }

  &.fa-thumb-icon {
    background: var(--neutral-100);
  }
}

.fa-ext {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  font-weight: 700;
  color: var(--neutral-500);
  text-transform: uppercase;
}

.fa-card-info {
  padding: 4px 6px;
}

.fa-card-name {
  display: block;
  font-size: var(--text-xxs);
  color: var(--neutral-700);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.3;
}

.fa-card-size {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--neutral-500);
}

.fa-card-del {
  position: absolute;
  top: 2px;
  right: 2px;
  width: 18px;
  height: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: var(--radius-sm);
  background: rgba(255, 255, 255, 0.9);
  color: var(--neutral-400);
  font-size: var(--text-sm);
  cursor: pointer;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.15s;

  &:hover {
    color: var(--danger-base);
  }
}

.fa-new-badge {
  position: absolute;
  top: 2px;
  left: 2px;
  font-size: var(--text-xxxs);
  font-weight: 700;
  color: var(--primary-600);
  background: rgba(255, 255, 255, 0.9);
  padding: 0 4px;
  border-radius: var(--radius-sm);
}

.fa-empty {
  text-align: left;
  font-size: var(--text-xs);
  padding: 4px 0 2px;
}

.fa-error {
  font-size: var(--text-xs);
  color: var(--danger-base);
  margin-top: var(--space-1);
}
</style>
