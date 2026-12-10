<template>
  <BaseModal teleport :title="root ? t('views.docTransfer.exportDocTitle', { title: root.title }) : t('views.docTransfer.exportTitle', { name: spaceName })" :closable="!busy" @close="emit('close')">
    <p class="m-0 mb-3 text-xs text-neutral-500">{{ t(root ? 'views.docTransfer.exportDocHint' : 'views.docTransfer.exportHint') }}</p>
    <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.include') }}</div>
    <label v-for="key in keys" :key="key" class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include[key]" type="checkbox" :data-test="`include-${key}`" /> {{ t(`views.docTransfer.include_${key}`) }}
    </label>
    <p v-if="progress" class="m-0 mt-3 text-xs text-neutral-500">{{ progress }}</p>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy" data-test="export" @click="reasonOpen = true">
        <span v-if="busy" class="btn-spin"></span>{{ t('views.issueTransfer.exportAction') }}
      </button>
    </template>
  </BaseModal>

  <PiiReasonModal
    v-if="reasonOpen"
    :title="t('views.docTransfer.exportReasonTitle')"
    :hint="t('views.docTransfer.exportReasonHint')"
    :confirm-label="t('views.issueTransfer.exportAction')"
    :busy="busy"
    @close="reasonOpen = false"
    @confirm="run"
  />
</template>

<script setup lang="ts">
// Exporting documents: a whole space, or one page and what is under it. The server takes the reason
// with the first page and records it.
import { reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import PiiReasonModal from '@/components/PiiReasonModal.vue'
import { useDialog } from '@/stores/dialogStore'
import { useOrgStore } from '@/stores/orgStore'
import { exportDocsAsItk } from '@/utils/itkDocs'
import { itkErrorMessage } from '@/utils/itkErrorMessage'

const props = defineProps<{ spaceId: string; spaceName: string; root?: { id: string; title: string } | null }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const dialog = useDialog()
const orgStore = useOrgStore()

const keys = ['attachments', 'comments', 'versions', 'reactions'] as const
const include = reactive({ attachments: true, comments: true, versions: true, reactions: false })
const reasonOpen = ref(false)
const busy = ref(false)
const progress = ref('')

async function run({ reason }: { reason: string }) {
  if (busy.value) return
  busy.value = true
  try {
    const warnings = await exportDocsAsItk({
      spaceId: props.spaceId, rootDocId: props.root?.id, orgSlug: orgStore.activeSlug || '', include: { ...include }, reason,
      onProgress: (stage, done, total) => { progress.value = t(`views.docTransfer.progress_${stage}`, { done, total }) },
    })
    if (warnings.length) await dialog.alert({ message: t('views.issueTransfer.exportWarnings', { names: warnings.slice(0, 20).map((w) => w.name).join(', ') }) })
    emit('close')
  } catch (e) {
    reasonOpen.value = false
    await dialog.alert({ message: itkErrorMessage(e, t) || t('privacy.exportFailed') })
  } finally {
    busy.value = false
  }
}
</script>
