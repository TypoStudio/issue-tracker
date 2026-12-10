<template>
  <BaseModal teleport width="720px" :title="t('views.docTransfer.importTitle')" :closable="!busy" :dirty="!!summary && !finished" @close="emit('close')">
    <template v-if="!summary">
      <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.docTransfer.importHint') }}</p>
      <label class="flex flex-col items-center gap-2 p-6 rounded-md border border-dashed border-neutral-300 cursor-pointer text-sm text-neutral-600" @dragover.prevent @drop.prevent="onDrop">
        <input type="file" accept=".itk" class="hidden" :disabled="busy" @change="onPick" />
        <span>{{ fileName || t('views.issueTransfer.pickFile') }}</span>
        <span v-if="busy" class="text-xs text-neutral-500">{{ t('views.issueTransfer.reading') }}</span>
      </label>
    </template>

    <template v-else>
      <section class="mb-4 text-sm text-neutral-700" data-test="file-summary">
        <div class="text-xs text-neutral-500">
          {{ t('views.issueTransfer.fileFormat', { version: String(summary.formatVersion), kind: String(summary.kind), size: formatBytes(summary.totalBytes) }) }}
          <template v-if="summary.orgName"> · {{ summary.orgName }}</template>
          <template v-if="summary.exportedAt"> · {{ new Date(summary.exportedAt).toLocaleString() }}</template>
        </div>
        <div class="text-xs text-neutral-500 mt-1">{{ t('views.docTransfer.summary', { docs: summary.docs, versions: summary.versions, comments: summary.comments, files: summary.files }) }}</div>
        <p class="m-0 mt-1 text-xs text-neutral-500">{{ t('views.issueTransfer.localOnly') }}</p>
      </section>

      <section v-if="validationError" class="mb-2 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="validation-error">
        <div class="font-semibold">{{ t('views.issueTransfer.validationTitle') }}</div>
        <div class="text-xs mt-1">{{ validationError }}</div>
      </section>

      <template v-else>
        <section v-if="resume" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="resume">
          {{ t('views.projectTransfer.resumeNotice', { done: resume.nextSeq - 1, total: resume.totalSeq }) }}
        </section>

        <section v-if="!resume" class="mb-4" data-test="target">
          <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.docTransfer.targetTitle') }}</div>
          <select v-model="spaceId" class="field w-full" data-test="space">
            <option v-for="s in spaces" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
          <p v-if="context?.target.isPublic" class="m-0 mt-1 text-xs text-danger" data-test="target-problem">{{ t('views.projectTransfer.targetPublic') }}</p>
          <label v-else-if="context?.target.widens" class="flex items-start gap-2 mt-2 p-2 rounded-md bg-warning-light text-xs text-neutral-800 cursor-pointer" data-test="widen">
            <input v-model="confirmWiden" type="checkbox" class="mt-[2px]" /> {{ t('views.docTransfer.widenConfirm') }}
          </label>
          <p class="m-0 mt-1 text-xs text-neutral-500">{{ t('views.docTransfer.codesHint') }}</p>
        </section>

        <template v-if="context && !resume">
          <section v-if="context.duplicates.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800">
            <div class="font-semibold">{{ t('views.issueTransfer.duplicateTitle') }}</div>
            <ul class="m-0 mt-1 pl-4 text-xs">
              <li v-for="(d, i) in context.duplicates" :key="i">{{ !d.visible ? t('views.issueTransfer.duplicateHidden') : d.projectName === 'org' ? t('views.docTransfer.orgSpace') : d.projectName }}</li>
            </ul>
            <label class="flex items-center gap-2 mt-2 cursor-pointer"><input v-model="confirmDuplicate" type="checkbox" /> {{ t('views.issueTransfer.duplicateConfirm') }}</label>
          </section>

          <section v-if="oversized.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800">
            <div class="font-semibold">{{ t('views.issueTransfer.skippedTitle') }}</div>
            <ul class="m-0 mt-1 pl-4 text-xs max-h-20 overflow-y-auto">
              <li v-for="f in oversized" :key="f.id">{{ f.name }} ({{ formatBytes(f.size) }})</li>
            </ul>
          </section>

          <DocVisibilityChoice v-model="visibility" :counts="summary.visibility" :teams="issueStore.teams" />

          <section v-if="people.length" class="mb-4">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.peopleTitle') }}</div>
            <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.docTransfer.peopleHint') }}</p>
            <div class="max-h-60 overflow-y-auto">
              <div v-for="p in people" :key="p.ref" class="flex items-center gap-2 py-1 text-sm">
                <div class="flex-1 min-w-0">
                  <div class="truncate text-neutral-800">{{ p.name || p.email || t('views.issueTransfer.unnamedPerson') }}</div>
                  <div class="truncate text-xs text-neutral-500">{{ p.email }}</div>
                  <div v-if="p.matchedBy" class="text-xs text-neutral-500">{{ t(`views.issueTransfer.matched_${p.matchedBy}`) }}</div>
                </div>
                <select v-model="users[p.ref]" class="field w-56 shrink-0">
                  <option value="">{{ t('views.issueTransfer.leaveEmpty') }}</option>
                  <option v-for="m in members" :key="m.userId" :value="m.userId">{{ m.name }}{{ m.email ? ` (${m.email})` : '' }}</option>
                </select>
              </div>
            </div>
          </section>

          <section v-if="unmappedCount" class="mb-2" data-test="personal-data">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.personalTitle', { count: unmappedCount }) }}</div>
            <label v-for="m in personalModes" :key="m" class="flex items-start gap-2 py-1 text-sm text-neutral-700 cursor-pointer">
              <input v-model="personalData" type="radio" :value="m" class="mt-[3px]" />
              <span>{{ t(`views.issueTransfer.personal_${m}`) }}<span class="block text-xs text-neutral-500">{{ t(`views.issueTransfer.personal_${m}_hint`) }}</span></span>
            </label>
          </section>
        </template>

        <section v-if="runError" class="mt-2 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="run-error">
          <div>{{ runError }}</div>
          <div class="text-xs mt-1">{{ t('views.docTransfer.retryHint') }}</div>
        </section>
        <p v-if="progress" class="m-0 mt-2 text-xs text-neutral-500" data-test="progress">{{ progress }}</p>
      </template>
    </template>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button v-if="canAbort" type="button" class="btn btn-text text-danger" :disabled="busy" data-test="abort" @click="undo">{{ t('views.projectTransfer.undo') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !canStart" data-test="start" @click="start">
        <span v-if="busy" class="btn-spin"></span>{{ t(resume || handle ? 'views.projectTransfer.continue' : 'views.issueTransfer.importAction') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// Importing a document file. It is read and checked here; the server is asked only about the target
// until the person confirms.
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import DocVisibilityChoice from '@/components/DocVisibilityChoice.vue'
import { useDialog } from '@/stores/dialogStore'
import { useAuthStore } from '@/stores/authStore'
import { useIssueStore } from '@/stores/issueStore'
import { readItkDocsArchive, type ItkDocsArchive } from '@/utils/itkArchive'
import { abortProjectImport, resumeProjectImport, runDocsImport } from '@/utils/itkProject'
import { beginDocsImport, docPeople, fetchDocsContext, summarizeDocsArchive, validateDocsArchive, type DocsFileSummary, type DocsImportContext, type DocVisibilityChoice as Choice } from '@/utils/itkDocs'
import type { ImportMember, ImportPerson, PersonalDataMode } from '@/utils/itkTransfer'
import { itkErrorMessage } from '@/utils/itkErrorMessage'

const props = defineProps<{ initialSpaceId: string }>()
const emit = defineEmits<{ close: []; imported: [spaceId: string] }>()

const { t } = useI18n()
const dialog = useDialog()
const auth = useAuthStore()
const issueStore = useIssueStore()

const archive = ref<ItkDocsArchive | null>(null)
const fileName = ref('')
const summary = ref<DocsFileSummary | null>(null)
const validationError = ref('')
const context = ref<DocsImportContext | null>(null)
const resume = computed(() => context.value?.resume || null)
const busy = ref(false)
const finished = ref(false)
const confirmDuplicate = ref(false)
const confirmWiden = ref(false)
const runError = ref('')
const progress = ref('')
const handle = ref<{ token: string } | null>(null)
const spaceId = ref(props.initialSpaceId === 'all' ? 'org' : props.initialSpaceId)
const visibility = ref<Choice>({ org: { mode: 'org' }, team: { mode: 'private' } })
const users = reactive<Record<string, string>>({})
const people = ref<ImportPerson[]>([])
const personalModes: PersonalDataMode[] = ['name_only', 'name_email', 'anonymize']
const personalData = ref<PersonalDataMode>('name_only')
const unmappedCount = computed(() => people.value.filter((p) => !users[p.ref]).length)

const spaces = computed(() => [{ id: 'org', name: t('views.docTransfer.orgSpace') }, ...issueStore.projects.filter((p) => p.template !== 'crm').map((p) => ({ id: p.id, name: p.name }))])

const members = computed<ImportMember[]>(() => {
  const list = issueStore.assignees
    .filter((a) => a.active !== false && !a.withdrawn && a.actorType === 'human')
    .map((a) => ({ userId: a.id, name: a.name || a.id, email: a.email || (a.id.includes('@') ? a.id : '') }))
  const me = auth.currentUser
  if (me?.userId && !list.some((m) => m.userId === me.userId)) list.unshift({ userId: me.userId, name: me.name || me.userId, email: '' })
  return list
})

const oversized = computed(() => {
  const max = context.value?.target.maxFileBytes
  return max && archive.value ? archive.value.payload.manifest.files.filter((f) => f.size > max) : []
})

const canStart = computed(() => {
  if (!summary.value || validationError.value || finished.value) return false
  if (resume.value || handle.value) return true
  const c = context.value
  if (!c || c.target.isPublic) return false
  if (c.target.widens && !confirmWiden.value) return false
  return !(c.duplicates.length && !confirmDuplicate.value)
})
const canAbort = computed(() => !finished.value && (!!resume.value || !!handle.value))
const formatBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)

async function refreshContext() {
  if (!archive.value || validationError.value) return
  try {
    context.value = await fetchDocsContext(spaceId.value, archive.value)
  } catch (e) {
    await dialog.alert({ message: itkErrorMessage(e, t) || t('views.issueTransfer.readFailed') })
  }
}
watch(spaceId, () => void refreshContext())

async function loadFile(file: File) {
  busy.value = true
  fileName.value = file.name
  validationError.value = ''
  try {
    const parsed = await readItkDocsArchive(file)
    archive.value = parsed
    summary.value = summarizeDocsArchive(parsed)
    try {
      validateDocsArchive(parsed)
    } catch (e) {
      validationError.value = itkErrorMessage(e, t)
      return
    }
    people.value = docPeople(parsed.payload.people, parsed.payload.chunks, parsed.payload.manifest.exportedBy, members.value, auth.currentUser?.userId || '')
    for (const p of people.value) users[p.ref] = p.matchedUserId || ''
    await refreshContext()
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

async function start() {
  if (!archive.value || busy.value || !canStart.value) return
  busy.value = true
  runError.value = ''
  try {
    const exportId = String(archive.value.payload.manifest.exportId)
    const job = resume.value || handle.value
      ? await resumeProjectImport(exportId)
      : await beginDocsImport({ archive: archive.value, spaceId: spaceId.value, mapping: { users }, confirmDuplicate: confirmDuplicate.value, personalData: personalData.value, visibility: visibility.value, confirmWiden: confirmWiden.value })
    handle.value = job
    await runDocsImport(archive.value, job, (stage, done, total) => { progress.value = t(`views.docTransfer.progress_${stage}`, { done, total }) })
    finished.value = true
    emit('imported', job.projectId)
  } catch (e) {
    runError.value = itkErrorMessage(e, t) || t('views.issueTransfer.importFailed')
  } finally {
    busy.value = false
  }
}

async function undo() {
  if (!archive.value || busy.value) return
  busy.value = true
  try {
    const token = handle.value?.token ?? (await resumeProjectImport(String(archive.value.payload.manifest.exportId))).token
    await abortProjectImport(token)
    emit('close')
  } catch (e) {
    runError.value = itkErrorMessage(e, t) || t('views.issueTransfer.importFailed')
  } finally {
    busy.value = false
  }
}
</script>
