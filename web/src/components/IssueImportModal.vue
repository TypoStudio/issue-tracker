<template>
  <BaseModal teleport width="720px" :title="t('views.issueTransfer.importTitle')" :closable="!busy" :dirty="!!summary && !done" @close="emit('close')">
    <!-- Step 1: choose the file -->
    <template v-if="!summary">
      <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.issueTransfer.importHint') }}</p>
      <label class="it-drop flex flex-col items-center gap-2 p-6 rounded-md border border-dashed border-neutral-300 cursor-pointer text-sm text-neutral-600" @dragover.prevent @drop.prevent="onDrop">
        <input type="file" accept=".itk" class="hidden" :disabled="busy" @change="onPick" />
        <span>{{ fileName || t('views.issueTransfer.pickFile') }}</span>
        <span v-if="busy" class="text-xs text-neutral-500">{{ t('views.issueTransfer.reading') }}</span>
      </label>
    </template>

    <!-- Step 2: preview and mapping -->
    <template v-else>
      <section class="mb-4 text-sm text-neutral-700" data-test="file-summary">
        <div class="text-xs text-neutral-500">{{ fileName }}</div>
        <div class="text-xs text-neutral-500 mt-1">
          {{ t('views.issueTransfer.fileFormat', { version: String(summary.formatVersion), kind: String(summary.kind), size: formatBytes(summary.totalBytes) }) }}
          <template v-if="summary.orgName"> · {{ summary.orgName }}</template>
          <template v-if="summary.exportedAt"> · {{ formatDate(summary.exportedAt) }}</template>
        </div>
        <div class="text-xs text-neutral-500 mt-1">
          {{ t('views.issueTransfer.summary', { issues: summary.issues.length, subIssues: summary.issues.filter((i) => i.isSub).length, comments: summary.comments, files: summary.files.length, links: preview?.summary.links ?? 0 }) }}
        </div>
        <ul class="m-0 mt-2 pl-0 list-none max-h-32 overflow-y-auto text-xs">
          <li v-for="i in summary.issues" :key="i.ref" class="flex gap-2 py-px" :class="{ 'pl-3': i.isSub }">
            <span class="shrink-0 text-neutral-500">{{ i.code }}</span>
            <span class="flex-1 min-w-0 truncate">{{ i.title }}</span>
            <span class="shrink-0 text-neutral-500">{{ t('views.issueTransfer.issueCounts', { comments: i.comments, attachments: i.attachments }) }}</span>
          </li>
        </ul>
        <ul v-if="summary.files.length" class="m-0 mt-2 pl-0 list-none max-h-24 overflow-y-auto text-xs" data-test="file-list">
          <li v-for="f in summary.files" :key="f.id" class="flex gap-2 py-px">
            <span class="flex-1 min-w-0 truncate">{{ f.name }}</span>
            <span class="shrink-0 text-neutral-500">{{ formatBytes(f.size) }}</span>
          </li>
        </ul>
        <p class="m-0 mt-2 text-xs text-neutral-500">{{ t('views.issueTransfer.localOnly') }}</p>
      </section>

      <section v-if="validationError" class="mb-2 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="validation-error">
        <div class="font-semibold">{{ t('views.issueTransfer.validationTitle') }}</div>
        <div class="text-xs mt-1">{{ validationError }}</div>
      </section>

      <template v-if="preview">
      <section v-if="preview.duplicates.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800">
        <div class="font-semibold">{{ t('views.issueTransfer.duplicateTitle') }}</div>
        <ul class="m-0 mt-1 pl-4 text-xs">
          <li v-for="(d, i) in preview.duplicates" :key="i">
            {{ d.visible ? `${d.code} · ${d.projectName}` : t('views.issueTransfer.duplicateHidden') }}
          </li>
        </ul>
        <label class="flex items-center gap-2 mt-2 cursor-pointer">
          <input v-model="confirmDuplicate" type="checkbox" /> {{ t('views.issueTransfer.duplicateConfirm') }}
        </label>
      </section>

      <section v-if="preview.skippedFiles.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800">
        <div class="font-semibold">{{ t('views.issueTransfer.skippedTitle') }}</div>
        <ul class="m-0 mt-1 pl-4 text-xs">
          <li v-for="f in preview.skippedFiles" :key="f.fileId">{{ f.name }} ({{ formatBytes(f.size) }})</li>
        </ul>
      </section>

      <section v-if="preview.invalidCustomFields?.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="invalid-fields">
        <div class="font-semibold">{{ t('views.issueTransfer.invalidFieldsTitle') }}</div>
        <ul class="m-0 mt-1 pl-4 text-xs">
          <li v-for="f in preview.invalidCustomFields" :key="f.key">{{ f.key }} ({{ f.count }})</li>
        </ul>
      </section>

      <section v-if="preview.people.length" class="mb-4">
        <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.peopleTitle') }}</div>
        <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.issueTransfer.peopleHint') }}</p>
        <div v-for="p in preview.people" :key="p.ref" class="flex items-center gap-2 py-1 text-sm">
          <div class="flex-1 min-w-0">
            <div class="truncate text-neutral-800">{{ p.name || p.email || t('views.issueTransfer.unnamedPerson') }}</div>
            <div class="truncate text-xs text-neutral-500">
              {{ p.email }}
              <template v-if="p.email && p.roles.length"> · </template>
              {{ p.roles.map(roleLabel).join(', ') }}
            </div>
            <!-- Suggestions only: the row applies when the import runs, so it has to be plain what chose it. -->
            <div v-if="p.matchedBy" class="text-xs text-neutral-500" data-test="suggested-by">{{ t(`views.issueTransfer.matched_${p.matchedBy}`) }}</div>
          </div>
          <select v-model="mapping.users[p.ref]" class="field w-56 shrink-0" :class="{ 'it-unmatched': !mapping.users[p.ref] }">
            <option value="">{{ t('views.issueTransfer.leaveEmpty') }}</option>
            <option v-if="meOption(p)" :value="meOption(p)!.userId">{{ meOption(p)!.label }}</option>
            <option v-for="m in preview.options.members" :key="m.userId" :value="m.userId">{{ m.name }}{{ m.email ? ` (${m.email})` : '' }}</option>
          </select>
        </div>
      </section>

      <section v-if="hasUnknown" class="mb-2">
        <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.valuesTitle') }}</div>
        <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.issueTransfer.valuesHint') }}</p>
        <div v-for="group in unknownGroups" :key="group.kind">
          <div v-for="u in group.items" :key="u.key" class="flex items-center gap-2 py-1 text-sm">
            <div class="flex-1 min-w-0 truncate">
              <span class="text-xs text-neutral-500 mr-2">{{ groupLabel(group.kind) }}</span>
              <span class="text-neutral-800">{{ u.key }}</span>
              <span class="text-xs text-neutral-500"> ({{ u.count }})</span>
            </div>
            <select v-model="mapping[group.kind][u.key]" class="field w-56 shrink-0">
              <option v-if="group.kind === 'customField'" value="">{{ t('views.issueTransfer.dropField') }}</option>
              <option v-for="o in preview.options[group.kind]" :key="o.key" :value="o.key">{{ o.label }}</option>
            </select>
          </div>
        </div>
      </section>

      <section v-if="preview.options.resolution.length" class="mb-2">
        <div class="flex items-center gap-2 py-1 text-sm">
          <div class="flex-1 min-w-0 text-neutral-700">
            {{ t('views.issueTransfer.defaultResolution') }}
            <span class="block text-xs text-neutral-500">{{ t('views.issueTransfer.defaultResolutionHint') }}</span>
          </div>
          <select v-model="mapping.defaultResolution" class="field w-56 shrink-0">
            <option v-for="o in preview.options.resolution" :key="o.key" :value="o.key">{{ o.label }}</option>
          </select>
        </div>
      </section>

      <section v-if="unmappedCount" class="mb-2" data-test="personal-data">
        <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.personalTitle', { count: unmappedCount }) }}</div>
        <label v-for="m in personalModes" :key="m" class="flex items-start gap-2 py-1 text-sm text-neutral-700 cursor-pointer">
          <input v-model="personalData" type="radio" :value="m" class="mt-[3px]" />
          <span>
            {{ t(`views.issueTransfer.personal_${m}`) }}
            <span class="block text-xs text-neutral-500">{{ t(`views.issueTransfer.personal_${m}_hint`) }}</span>
          </span>
        </label>
      </section>

      <p v-if="progress" class="m-0 mt-2 text-xs text-neutral-500">{{ progress }}</p>
      </template>
    </template>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !canImport" @click="runImport">
        <span v-if="busy" class="btn-spin"></span>{{ t('views.issueTransfer.importAction') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// Importing an `.itk` file into the current project. The file is opened and checked here and the
// preview is drawn from that; the server is asked only about the target (options, earlier imports).
// Its content leaves this browser when the person presses Import, not before.
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import { useDialog } from '@/stores/dialogStore'
import { useAuthStore } from '@/stores/authStore'
import { useIssueStore } from '@/stores/issueStore'
import { readItkArchive, type ItkArchive } from '@/utils/itkArchive'
import { validateItkPayload } from '@/utils/itkValidate'
import {
  buildLocalPreview, commitImport, fetchImportContext, summarizeArchive,
  type ImportFileSummary, type ImportMapping, type ImportMember, type ImportPerson, type ImportPreview, type ImportResult, type PersonalDataMode,
} from '@/utils/itkTransfer'
import { itkErrorMessage } from '@/utils/itkErrorMessage'

const props = defineProps<{ projectId: string }>()
const emit = defineEmits<{ close: []; imported: [result: ImportResult] }>()

const { t, te } = useI18n()
const dialog = useDialog()
const auth = useAuthStore()
const issueStore = useIssueStore()

const archive = ref<ItkArchive | null>(null)
const fileName = ref('')
const summary = ref<ImportFileSummary | null>(null)
const preview = ref<ImportPreview | null>(null)
const validationError = ref('')
const busy = ref(false)
const done = ref(false)
const confirmDuplicate = ref(false)
const uploadDone = ref(0)
const uploadTotal = ref(0)
const mapping = reactive<ImportMapping>({ users: {}, status: {}, type: {}, priority: {}, resolution: {}, customField: {}, defaultResolution: '' })
const personalModes: PersonalDataMode[] = ['name_only', 'name_email', 'anonymize']
const personalData = ref<PersonalDataMode>('name_only')

const progress = computed(() => (busy.value && uploadTotal.value ? t('views.issueTransfer.progressFiles', { done: uploadDone.value, total: uploadTotal.value }) : ''))
const unmappedCount = computed(() => (preview.value?.people || []).filter((p) => !mapping.users[p.ref]).length)

type UnknownKind = 'status' | 'type' | 'priority' | 'resolution' | 'customField'
const unknownGroups = computed(() => {
  const u = preview.value?.unknown
  if (!u) return []
  return (['status', 'type', 'priority', 'resolution', 'customField'] as UnknownKind[]).map((kind) => ({ kind, items: u[kind] })).filter((g) => g.items.length)
})
const hasUnknown = computed(() => unknownGroups.value.length > 0)

const canImport = computed(() => {
  const p = preview.value
  if (!p || validationError.value) return false
  if (p.duplicates.length && !confirmDuplicate.value) return false
  return unknownGroups.value.every((g) => g.kind === 'customField' || g.items.every((u) => !!mapping[g.kind][u.key]))
})

const formatDate = (iso: string) => new Date(iso).toLocaleString()
const formatBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)
const groupLabel = (kind: string) => t(`views.issueTransfer.kind_${kind}`)
const roleLabel = (role: string) => (te(`views.issueTransfer.role_${role}`) ? t(`views.issueTransfer.role_${role}`) : role)

// The importer always appears as a choice even when they are not an org member (a platform admin,
// for instance), or the exporter row would have nothing selected.
function meOption(p: ImportPerson) {
  const id = p.matchedBy === 'exporter' ? p.matchedUserId : ''
  if (!id || preview.value?.options.members.some((m) => m.userId === id)) return null
  return { userId: id, label: auth.currentUser?.name || id }
}

function seedMapping(p: ImportPreview) {
  for (const person of p.people) mapping.users[person.ref] = person.matchedUserId || ''
  const pick = (kind: Exclude<UnknownKind, 'customField'>, fallback: string) => {
    const opts = p.options[kind]
    const def = opts.find((o) => o.key === fallback)?.key || opts[0]?.key || ''
    for (const u of p.unknown[kind]) mapping[kind][u.key] = def
  }
  pick('status', 'backlog')
  pick('type', 'task')
  pick('priority', 'medium')
  pick('resolution', 'fixed')
  for (const u of p.unknown.customField) mapping.customField[u.key] = ''
  mapping.defaultResolution = p.options.resolution[0]?.key || ''
}

// The org members the client already holds, so matching people sends nothing.
function currentMembers(): ImportMember[] {
  return issueStore.assignees
    .filter((a) => a.active !== false && !a.withdrawn && a.actorType === 'human')
    .map((a) => ({ userId: a.id, name: a.name || a.id, email: a.email || (a.id.includes('@') ? a.id : '') }))
}

async function loadFile(file: File) {
  busy.value = true
  fileName.value = file.name
  validationError.value = ''
  preview.value = null
  try {
    const parsed = await readItkArchive(file)
    archive.value = parsed
    summary.value = summarizeArchive(parsed)
    try {
      validateItkPayload(parsed.payload)
    } catch (e) {
      validationError.value = itkErrorMessage(e, t)
      return
    }
    const context = await fetchImportContext(props.projectId, parsed.payload.manifest.exportId)
    const result = buildLocalPreview(parsed, context, currentMembers(), auth.currentUser?.userId || '')
    seedMapping(result)
    preview.value = result
  } catch (e) {
    archive.value = null
    summary.value = null
    fileName.value = ''
    await dialog.alert({ message: itkErrorMessage(e, t) || t('views.issueTransfer.readFailed') })
  } finally {
    busy.value = false
  }
}

function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void loadFile(file)
}

function onDrop(e: DragEvent) {
  const file = e.dataTransfer?.files?.[0]
  if (file && !busy.value) void loadFile(file)
}

async function runImport() {
  if (!preview.value || !archive.value || busy.value || !canImport.value) return
  busy.value = true
  try {
    const result = await commitImport({
      projectId: props.projectId, archive: archive.value, mapping,
      confirmDuplicate: confirmDuplicate.value,
      personalData: personalData.value,
      onProgress: (d, total) => { uploadDone.value = d; uploadTotal.value = total },
    })
    done.value = true
    emit('imported', result)
  } catch (e) {
    await dialog.alert({ message: itkErrorMessage(e, t) || t('views.issueTransfer.importFailed') })
  } finally {
    busy.value = false
  }
}
</script>

<style scoped>
.it-unmatched { color: var(--neutral-500); }
.it-drop:hover { border-color: var(--primary-400); }
</style>
