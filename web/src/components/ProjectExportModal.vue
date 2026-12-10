<template>
  <BaseModal teleport :title="t('views.projectTransfer.exportTitle', { name: project.name })" :closable="!busy" @close="emit('close')">
    <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.projectTransfer.exportHint') }}</p>
    <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.include') }}</div>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.attachments" type="checkbox" /> {{ t('views.issueTransfer.includeAttachments') }}
    </label>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.comments" type="checkbox" /> {{ t('views.issueTransfer.includeComments') }}
    </label>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.documents" type="checkbox" data-test="include-documents" /> {{ t('views.projectTransfer.includeDocuments') }}
    </label>
    <template v-if="isCrm">
      <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
        <input v-model="include.contacts" type="checkbox" data-test="include-contacts" /> {{ t('views.projectTransfer.includeContacts') }}
      </label>
      <p class="m-0 mt-1 text-xs text-neutral-500" data-test="crm-hint">{{ t('views.projectTransfer.crmExportHint') }}</p>
    </template>
    <p class="m-0 mt-3 text-xs text-neutral-500" data-test="not-included">{{ t('views.projectTransfer.notIncluded') }}</p>
    <p v-if="progress" class="m-0 mt-3 text-xs text-neutral-500">{{ progress }}</p>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy" @click="reasonOpen = true">
        <span v-if="busy" class="btn-spin"></span>{{ t('views.issueTransfer.exportAction') }}
      </button>
    </template>
  </BaseModal>

  <PiiReasonModal
    v-if="reasonOpen"
    :title="t('views.projectTransfer.exportReasonTitle')"
    :hint="t(isCrm && include.contacts ? 'views.projectTransfer.crmReasonHint' : 'views.projectTransfer.exportReasonHint')"
    :confirm-label="t('views.issueTransfer.exportAction')"
    :busy="busy"
    @close="reasonOpen = false"
    @confirm="run"
  />
</template>

<script setup lang="ts">
// Exporting a whole project. The server takes the reason with the first page and records it.
import { reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import PiiReasonModal from '@/components/PiiReasonModal.vue'
import { useDialog } from '@/stores/dialogStore'
import { useOrgStore } from '@/stores/orgStore'
import { exportProjectAsItk } from '@/utils/itkProject'
import { itkErrorMessage } from '@/utils/itkErrorMessage'

const props = defineProps<{ project: { id: string; name: string; prefix: string; template?: string } }>()
const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const dialog = useDialog()
const orgStore = useOrgStore()

const isCrm = props.project.template === 'crm'
// Contacts are personal data; a CRM export carries them only when asked for.
const include = reactive({ attachments: true, comments: true, documents: true, contacts: false })
const reasonOpen = ref(false)
const busy = ref(false)
const progress = ref('')

async function run({ reason }: { reason: string }) {
  if (busy.value) return
  busy.value = true
  try {
    const warnings = await exportProjectAsItk({
      projectId: props.project.id, prefix: props.project.prefix, orgSlug: orgStore.activeSlug || '', include: { ...include }, reason,
      onProgress: (stage, done, total) => { progress.value = t(`views.projectTransfer.progress_${stage}`, { done, total }) },
    })
    if (warnings.length) {
      await dialog.alert({ message: t('views.issueTransfer.exportWarnings', { names: warnings.slice(0, 20).map((w) => w.name).join(', ') }) })
    }
    emit('close')
  } catch (e) {
    reasonOpen.value = false
    await dialog.alert({ message: itkErrorMessage(e, t) || t('privacy.exportFailed') })
  } finally {
    busy.value = false
  }
}
</script>
