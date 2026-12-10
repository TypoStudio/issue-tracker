<template>
  <BaseModal teleport :title="t('views.issueTransfer.exportTitle', { code: issue.code })" :closable="!busy" @close="emit('close')">
    <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.issueTransfer.exportHint') }}</p>

    <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.format') }}</div>
    <label class="flex items-start gap-2 mb-2 text-sm text-neutral-700 cursor-pointer">
      <input v-model="format" type="radio" value="itk" class="mt-[3px]" />
      <span>
        {{ t('views.issueTransfer.formatItk') }}
        <span class="block text-xs text-neutral-500">{{ t('views.issueTransfer.formatItkHint') }}</span>
      </span>
    </label>
    <label class="flex items-start gap-2 mb-3 text-sm text-neutral-700 cursor-pointer">
      <input v-model="format" type="radio" value="pdf" class="mt-[3px]" />
      <span>
        {{ t('views.issueTransfer.formatPdf') }}
        <span class="block text-xs text-neutral-500">{{ t('views.issueTransfer.formatPdfHint') }}</span>
      </span>
    </label>

    <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.include') }}</div>
    <label v-if="format === 'itk'" class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.attachments" type="checkbox" /> {{ t('views.issueTransfer.includeAttachments') }}
    </label>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.subIssues" type="checkbox" /> {{ t('views.issueTransfer.includeSubIssues') }}
    </label>
    <label class="flex items-center gap-2 mb-1 text-sm text-neutral-700 cursor-pointer">
      <input v-model="include.comments" type="checkbox" /> {{ t('views.issueTransfer.includeComments') }}
    </label>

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
    :title="t('views.issueTransfer.exportReasonTitle')"
    :hint="t('views.issueTransfer.exportReasonHint')"
    :confirm-label="t('views.issueTransfer.exportAction')"
    :busy="busy"
    @close="reasonOpen = false"
    @confirm="run"
  />
</template>

<script setup lang="ts">
// Exporting one issue. The reason prompt comes last, right before anything leaves the server: the
// server takes it with the request and records it before answering.
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import PiiReasonModal from '@/components/PiiReasonModal.vue'
import { useDialog } from '@/stores/dialogStore'
import { useOrgStore } from '@/stores/orgStore'
import { exportIssueAsItk, fetchIssueExport, type ExportWarning } from '@/utils/itkTransfer'
import { buildIssuePrintHtml, printIssue } from '@/utils/issuePrint'
import { itkErrorMessage } from '@/utils/itkErrorMessage'
import { statusLabelMap } from '@/utils/issue'

const props = defineProps<{ issue: { id: string; projectId: string; code: string; title: string } }>()
const emit = defineEmits<{ close: [] }>()

const { t, te } = useI18n()
const dialog = useDialog()
const orgStore = useOrgStore()

const format = ref<'itk' | 'pdf'>('itk')
const include = reactive({ attachments: true, subIssues: true, comments: true })
const reasonOpen = ref(false)
const busy = ref(false)
const fileDone = ref(0)
const fileTotal = ref(0)
const progress = computed(() =>
  busy.value && fileTotal.value ? t('views.issueTransfer.progressFiles', { done: fileDone.value, total: fileTotal.value }) : '',
)

const labelOf = (group: string, key: string) => (te(`${group}.${key}`) ? t(`${group}.${key}`) : key)

async function exportPdf(reason: string) {
  const options = { attachments: false, subIssues: include.subIssues, comments: include.comments }
  const data = await fetchIssueExport(props.issue.projectId, props.issue.id, options, { reason, format: 'pdf' })
  const html = buildIssuePrintHtml(data, {
    status: (k) => statusLabelMap[k] || labelOf('status', k),
    type: (k) => labelOf('type', k),
    priority: (k) => labelOf('priority', k),
    reporter: t('views.issueDetailModal.reporter'),
    assignees: t('views.issueTransfer.assignees'),
    period: t('views.issueTransfer.period'),
    tags: t('views.issueTransfer.tags'),
    description: t('views.issueTransfer.description'),
    subIssues: t('views.issueTransfer.includeSubIssues'),
    comments: t('views.issueDetailModal.comments'),
    exportedNote: t('views.issueTransfer.pdfGeneratedAt'),
  }, new Date().toLocaleString())
  printIssue(html, `${props.issue.code} ${props.issue.title}`)
}

async function run({ reason }: { reason: string }) {
  if (busy.value) return
  busy.value = true
  try {
    let warnings: ExportWarning[] = []
    if (format.value === 'pdf') {
      await exportPdf(reason)
    } else {
      warnings = await exportIssueAsItk({
        projectId: props.issue.projectId,
        issueId: props.issue.id,
        issueCode: props.issue.code,
        orgSlug: orgStore.activeSlug || '',
        include: { ...include },
        reason,
        onProgress: (done, total) => { fileDone.value = done; fileTotal.value = total },
      })
    }
    if (warnings.length) {
      await dialog.alert({ message: t('views.issueTransfer.exportWarnings', { names: warnings.map((w) => w.name).join(', ') }) })
    }
    emit('close')
  } catch (e: any) {
    reasonOpen.value = false
    await dialog.alert({ message: itkErrorMessage(e, t) || t('privacy.exportFailed') })
  } finally {
    busy.value = false
  }
}
</script>
