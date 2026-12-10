<template>
  <!-- 조직 설정 패널(z-1100) 위에서 열리므로 z-1200 유지. -->
  <BaseModal
    max-height="90vh"
    :title="title"
    :closable="!running"
    body-class="overflow-y-auto px-5 pb-2 flex flex-col gap-3"
    @close="emit('close')"
  >
    <!-- In progress: show only the progress -->
    <template v-if="running || done">
      <p class="m-0 text-sm font-semibold text-neutral-700">{{ done ? t('purge.completed') : t('purge.deleting') }}</p>
      <div class="w-full h-2.5 bg-neutral-100 rounded-full overflow-hidden">
        <div class="h-full rounded-full transition-[width] duration-200 ease-linear" :class="done ? 'bg-success-dark' : 'bg-danger'" :style="{ width: percent + '%' }"></div>
      </div>
      <p class="m-0 text-sm font-semibold text-neutral-800">{{ percent }}% <span class="font-normal text-neutral-500 font-mono text-xs">({{ progress.deleted }} / {{ progress.total }})</span></p>
    </template>

    <!-- Confirmation step: count preview plus a name to type -->
    <template v-else>
      <p class="m-0 text-sm text-neutral-700 whitespace-pre-line">{{ message }}</p>

      <div v-if="previewLoading" class="text-sm text-neutral-500">{{ t('purge.loadingPreview') }}</div>
      <template v-else>
        <p class="m-0 text-sm font-semibold text-neutral-900">{{ previewTotal > 0 ? t('purge.summary', { count: previewTotal }) : t('purge.empty') }}</p>
        <ul v-if="previewRows.length" class="list-none m-0 p-3 bg-neutral-25 border border-solid border-neutral-100 rounded-md flex flex-col gap-1">
          <li v-for="row in previewRows" :key="row.key" class="flex justify-between text-sm">
            <span class="text-neutral-600">{{ row.label }}</span>
            <span class="font-mono font-semibold text-neutral-900">{{ row.count }}</span>
          </li>
        </ul>
        <p v-if="keepInfo" class="m-0 text-xs text-neutral-500">{{ keepInfo.label }}: <strong class="text-neutral-700">{{ preview[keepInfo.key] ?? 0 }}</strong></p>
      </template>

      <label class="text-xs font-semibold text-neutral-600" :for="inputId">{{ t('purge.typeToConfirm', { name: requireMatch }) }}</label>
      <input
        :id="inputId"
        v-model="typed"
        type="text"
        class="h-9 px-3 border border-solid border-neutral-200 rounded-md text-sm text-neutral-800 bg-neutral-0 outline-none w-full box-border focus:border-danger focus:shadow-[0_0_0_3px_var(--danger-light)]"
        autocomplete="off"
        spellcheck="false"
        :placeholder="requireMatch"
        @keyup.enter="canConfirm && start()"
      />
      <p v-if="errorMsg" class="m-0 text-sm text-danger-dark">{{ errorMsg }}</p>
    </template>

    <template #footer="{ close }">
      <template v-if="!done">
        <button type="button" class="btn btn-text" :disabled="running" @click="close()">{{ t('common.cancel') }}</button>
        <button v-if="!running" type="button" class="btn btn-danger" :disabled="!canConfirm" @click="start">
          {{ confirmLabel || t('purge.confirm') }}
        </button>
      </template>
      <button v-else type="button" class="btn btn-primary" @click="close()">{{ t('common.close') }}</button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'

const { t } = useI18n()

const props = defineProps<{
  title: string
  message: string
  requireMatch: string            // must be typed exactly to enable the button
  confirmLabel?: string
  // Loads the count preview, returning a { key: count } map.
  loadPreview: () => Promise<Record<string, number>>
  // Performs the delete, calling onProgress(deleted, total). Resolving means it finished.
  runPurge: (onProgress: (deleted: number, total: number) => void) => Promise<void>
  // Maps a preview key to its display label.
  labels: Record<string, string>
  // Information about what is kept rather than deleted (excluded from the total) — accounts belonging to another org, for instance.
  keepInfo?: { label: string; key: string }
}>()

const emit = defineEmits<{ (e: 'close'): void; (e: 'done'): void }>()

const inputId = `purge-confirm-${Math.random().toString(36).slice(2, 8)}`
const typed = ref('')
const running = ref(false)
const done = ref(false)
const errorMsg = ref<string | null>(null)
const progress = ref({ deleted: 0, total: 0 })

const previewLoading = ref(true)
const preview = ref<Record<string, number>>({})

const previewRows = computed(() =>
  Object.entries(props.labels)
    .map(([key, label]) => ({ key, label, count: preview.value[key] ?? 0 }))
    .filter(r => r.count > 0),
)
// The total counts the labeled entries; individual zeros are hidden but the total always shows.
const previewTotal = computed(() =>
  Object.keys(props.labels).reduce((sum, key) => sum + (preview.value[key] ?? 0), 0),
)

const canConfirm = computed(() => !running.value && typed.value === props.requireMatch)
const percent = computed(() => {
  if (!progress.value.total) return done.value ? 100 : 0
  return Math.min(100, Math.round((progress.value.deleted / progress.value.total) * 100))
})

onMounted(async () => {
  try {
    preview.value = await props.loadPreview()
  } catch (err: any) {
    errorMsg.value = err?.message || t('purge.previewFailed')
  } finally {
    previewLoading.value = false
  }
})

async function start() {
  if (!canConfirm.value || running.value) return
  running.value = true
  errorMsg.value = null
  progress.value = { deleted: 0, total: 0 }
  try {
    await props.runPurge((deleted, total) => {
      progress.value = { deleted, total }
    })
    done.value = true
    // Release the lock so the close button / X can dismiss the finished modal (closable = !running).
    running.value = false
    emit('done')
  } catch (err: any) {
    errorMsg.value = err?.message || t('purge.failed')
    running.value = false
  }
}
</script>
