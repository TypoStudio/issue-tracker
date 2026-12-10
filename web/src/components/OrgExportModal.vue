<template>
  <BaseModal teleport :title="t('views.orgTransfer.exportTitle')" :closable="!busy" @close="emit('close')">
    <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.orgTransfer.exportHint') }}</p>
    <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.include') }}</div>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.attachments" type="checkbox" /> {{ t('views.issueTransfer.includeAttachments') }}
    </label>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.comments" type="checkbox" /> {{ t('views.issueTransfer.includeComments') }}
    </label>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.contacts" type="checkbox" data-test="include-contacts" /> {{ t('views.orgTransfer.includeContacts') }}
    </label>
    <p class="m-0 mt-3 text-xs text-neutral-500" data-test="not-included">{{ t('views.orgTransfer.notIncluded') }}</p>
    <p v-if="progress" class="m-0 mt-3 text-xs text-neutral-500" data-test="progress">{{ progress }}</p>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy" data-test="export" @click="reasonOpen = true">
        <span v-if="busy" class="btn-spin"></span>{{ t('views.issueTransfer.exportAction') }}
      </button>
    </template>
  </BaseModal>

  <PiiReasonModal
    v-if="reasonOpen"
    :title="t('views.orgTransfer.exportReasonTitle')"
    :hint="t('views.orgTransfer.exportReasonHint')"
    :confirm-label="t('views.issueTransfer.exportAction')"
    :busy="busy"
    @close="reasonOpen = false"
    @confirm="run"
  />
</template>

<script setup lang="ts">
// Exporting the whole org. The server records the reason with the header and again with each project.
import { reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import PiiReasonModal from '@/components/PiiReasonModal.vue'
import { useDialog } from '@/stores/dialogStore'
import { useOrgStore } from '@/stores/orgStore'
import { exportOrgAsItk } from '@/utils/itkOrg'
import { itkErrorMessage } from '@/utils/itkErrorMessage'

const emit = defineEmits<{ close: [] }>()

const { t } = useI18n()
const dialog = useDialog()
const orgStore = useOrgStore()

// Contacts are personal data; they go only when asked for, as with one CRM project.
const include = reactive({ attachments: true, comments: true, contacts: false })
const reasonOpen = ref(false)
const busy = ref(false)
const progress = ref('')

async function run({ reason }: { reason: string }) {
  if (busy.value) return
  busy.value = true
  try {
    const warnings = await exportOrgAsItk({
      orgSlug: orgStore.activeSlug || '', include: { ...include }, reason,
      onProgress: (stage, done, total, name) => { progress.value = t(`views.orgTransfer.progress_${stage}`, { done: done + 1, total, name: name || '' }) },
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
