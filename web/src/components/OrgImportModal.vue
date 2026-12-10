<template>
  <BaseModal teleport width="760px" :title="t('views.orgTransfer.importTitle')" :closable="!busy" :dirty="!!summary && !finished" @close="emit('close')">
    <template v-if="!summary">
      <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.orgTransfer.importHint') }}</p>
      <label class="flex flex-col items-center gap-2 p-6 rounded-md border border-dashed border-neutral-300 cursor-pointer text-sm text-neutral-600" @dragover.prevent @drop.prevent="onDrop">
        <input type="file" accept=".itk" class="hidden" :disabled="busy" data-test="file" @change="onPick" />
        <span>{{ fileName || t('views.issueTransfer.pickFile') }}</span>
        <span v-if="busy" class="text-xs text-neutral-500">{{ t('views.issueTransfer.reading') }}</span>
      </label>
    </template>

    <template v-else>
      <section class="mb-4 text-sm text-neutral-700" data-test="file-summary">
        <div class="font-semibold">{{ summary.orgName }}</div>
        <div class="text-xs text-neutral-500 mt-1">
          {{ formatBytes(summary.size) }}<template v-if="summary.exportedAt"> · {{ formatDate(summary.exportedAt) }}</template>
          <template v-if="summary.orgDocs"> · {{ t('views.orgTransfer.orgDocs') }}</template>
        </div>
        <div class="text-xs text-neutral-500 mt-1">{{ t('views.orgTransfer.summary', { ...summary }) }}</div>
        <p class="m-0 mt-2 text-xs text-neutral-500">{{ t('views.orgTransfer.notIncluded') }}</p>
        <p class="m-0 mt-1 text-xs text-neutral-500">{{ t('views.issueTransfer.localOnly') }}</p>
      </section>

      <section v-if="validationError" class="mb-2 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="validation-error">
        <div class="font-semibold">{{ t('views.issueTransfer.validationTitle') }}</div>
        <div class="text-xs mt-1">{{ validationError }}</div>
      </section>

      <template v-else-if="preview">
        <section v-if="handle" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="resume">
          {{ t('views.orgTransfer.resumeNotice') }}
        </section>

        <template v-else>
          <section v-if="context?.duplicates.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="duplicate">
            <div class="font-semibold">{{ t('views.orgTransfer.duplicateTitle') }}</div>
            <label class="flex items-center gap-2 mt-2 cursor-pointer"><input v-model="confirmDuplicate" type="checkbox" /> {{ t('views.orgTransfer.duplicateConfirm') }}</label>
          </section>

          <section class="mb-4" data-test="people">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.orgTransfer.peopleTitle') }} ({{ preview.users.length }})</div>
            <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.orgTransfer.peopleHint') }}</p>
            <div class="max-h-60 overflow-y-auto">
              <div v-for="u in preview.users" :key="u.ref" class="flex items-center gap-2 py-1 text-sm">
                <div class="flex-1 min-w-0">
                  <div class="truncate text-neutral-800">{{ u.name || u.email || t('views.issueTransfer.unnamedPerson') }}<span v-if="u.withdrawn" class="ml-1 text-xs text-neutral-500">({{ t('views.orgTransfer.archivedTag') }})</span></div>
                  <div class="truncate text-xs text-neutral-500">{{ u.email || t('views.orgTransfer.noEmail') }}</div>
                  <div v-if="u.matchedBy" class="text-xs text-neutral-500">{{ t(`views.issueTransfer.matched_${u.matchedBy}`) }}</div>
                </div>
                <select v-model="userChoice[u.ref]" class="field w-60 shrink-0" :data-test="`user-${u.ref}`">
                  <option v-if="u.email" :value="CREATE_ARCHIVED">{{ t('views.orgTransfer.createArchived') }}</option>
                  <option value="">{{ t('views.issueTransfer.leaveEmpty') }}</option>
                  <option v-for="m in memberOptions" :key="m.userId" :value="m.userId">{{ m.name }}{{ m.email ? ` (${m.email})` : '' }}{{ m.withdrawn ? ` · ${t('views.orgTransfer.archivedTag')}` : '' }}</option>
                </select>
              </div>
            </div>
          </section>

          <section v-if="preview.teams.length" class="mb-4" data-test="teams">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.orgTransfer.teamsTitle') }}</div>
            <div v-for="x in preview.teams" :key="x.ref" class="flex items-center gap-2 py-1 text-sm">
              <div class="flex-1 min-w-0 truncate text-neutral-800">{{ x.name }}</div>
              <select v-model="teamChoice[x.ref]" class="field w-60 shrink-0" :data-test="`team-${x.ref}`">
                <option value="">{{ t('views.orgTransfer.teamCreate') }}</option>
                <option v-for="o in context?.teams || []" :key="o.id" :value="o.id">{{ t('views.orgTransfer.teamJoin', { name: o.name }) }}</option>
              </select>
            </div>
          </section>

          <section class="mb-4" data-test="projects">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.orgTransfer.projectsTitle') }} ({{ preview.projects.length }})</div>
            <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.orgTransfer.projectsHint') }}</p>
            <div class="max-h-60 overflow-y-auto">
              <div v-for="p in preview.projects" :key="p.key" class="py-1">
                <div class="flex items-center gap-2">
                  <input v-model="places[p.key]!.name" class="field flex-1" :data-test="`name-${p.key}`" />
                  <input v-model="places[p.key]!.prefix" class="field w-32" :data-test="`prefix-${p.key}`" />
                  <span v-if="isEmpty(p.key)" class="text-xs text-neutral-500 shrink-0">{{ t('views.orgTransfer.emptyProject') }}</span>
                </div>
                <p v-if="placeProblem(p.key)" class="m-0 mt-1 text-xs text-danger" :data-test="`place-problem-${p.key}`">{{ placeProblem(p.key) }}</p>
              </div>
            </div>
          </section>

          <p v-if="preview.addedOptions" class="m-0 mb-2 text-xs text-neutral-500" data-test="added-options">{{ t('views.orgTransfer.addedOptions', { count: preview.addedOptions }) }}</p>
        </template>

        <section v-if="runError" class="mt-2 p-3 rounded-md bg-warning-light text-sm text-neutral-800" data-test="run-error">
          <div>{{ runError }}</div>
          <div class="text-xs mt-1">{{ t('views.orgTransfer.retryHint') }}</div>
        </section>
        <p v-if="progress" class="m-0 mt-2 text-xs text-neutral-500" data-test="progress">{{ progress }}</p>
      </template>
    </template>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" :disabled="busy" @click="close()">{{ t('common.cancel') }}</button>
      <button v-if="handle && !finished" type="button" class="btn btn-text text-danger" :disabled="busy" data-test="stop" @click="stop">{{ t('views.orgTransfer.stop') }}</button>
      <button v-if="runError && currentPart" type="button" class="btn btn-text" :disabled="busy" data-test="skip" @click="skip">{{ t('views.orgTransfer.skipPart') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !canStart" data-test="start" @click="start">
        <span v-if="busy" class="btn-spin"></span>{{ t(handle ? 'views.orgTransfer.continue' : 'views.issueTransfer.importAction') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// Importing a whole org. The file is read and checked here; the server is told only the export id
// until Import. The org's people and teams are settled first, then each project runs through the
// project import of its own, and a stopped run carries on from this dialog.
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import { useDialog } from '@/stores/dialogStore'
import { useAuthStore } from '@/stores/authStore'
import {
  abortOrgImport, beginOrgImport, buildOrgPreview, CREATE_ARCHIVED, fetchOrgContext, readItkOrgArchive, runOrgImport, skipOrgPart, summarizeOrgArchive,
  type ItkOrgArchive, type OrgFileSummary, type OrgHandle, type OrgImportContext, type OrgPreview,
} from '@/utils/itkOrg'
import { ItkValidationError } from '@/utils/itkValidate'
import { itkErrorMessage } from '@/utils/itkErrorMessage'

const emit = defineEmits<{ close: []; imported: [] }>()

const { t } = useI18n()
const dialog = useDialog()
const auth = useAuthStore()

const archive = ref<ItkOrgArchive | null>(null)
const fileName = ref('')
const summary = ref<OrgFileSummary | null>(null)
const validationError = ref('')
const context = ref<OrgImportContext | null>(null)
const preview = ref<OrgPreview | null>(null)
const handle = ref<OrgHandle | null>(null)
const busy = ref(false)
const finished = ref(false)
const confirmDuplicate = ref(false)
const runError = ref('')
const progress = ref('')
const currentPart = ref('')

const userChoice = reactive<Record<string, string>>({})
const teamChoice = reactive<Record<string, string>>({})
const places = reactive<Record<string, { name: string; prefix: string }>>({})

const meId = computed(() => auth.currentUser?.userId || '')
// Anyone in the org, archived included, and the importer, who may not be a member (a platform admin).
const memberOptions = computed(() => {
  const list = [...(context.value?.members || [])]
  const me = auth.currentUser
  if (me?.userId && !list.some((m) => m.userId === me.userId)) list.unshift({ userId: me.userId, name: me.name || me.userId, email: '', withdrawn: false })
  return list
})

const PREFIX_RE = /^[A-Za-z][A-Za-z0-9]{0,19}$/
const isEmpty = (key: string) => !archive.value?.header.projects.find((p) => p.key === key)?.part
function placeProblem(key: string): string {
  const place = places[key]
  if (!place) return ''
  const prefix = place.prefix.trim().toUpperCase()
  if (!PREFIX_RE.test(prefix)) return t('views.orgTransfer.prefixInvalid')
  const others = Object.entries(places).filter(([k]) => k !== key)
  if ((context.value?.projects || []).some((p) => p.prefix === prefix) || others.some(([, o]) => o.prefix.trim().toUpperCase() === prefix)) return t('views.orgTransfer.prefixTaken')
  if (!place.name.trim()) return t('views.orgTransfer.nameTaken')
  if ((context.value?.projects || []).some((p) => p.name === place.name.trim()) || others.some(([, o]) => o.name.trim() === place.name.trim())) return t('views.orgTransfer.nameTaken')
  return ''
}

const canStart = computed(() => {
  if (!summary.value || validationError.value || finished.value || !preview.value) return false
  if (handle.value) return true
  if (context.value?.duplicates.length && !confirmDuplicate.value) return false
  return preview.value.projects.every((p) => !placeProblem(p.key))
})

const formatDate = (iso: string) => new Date(iso).toLocaleString()
const formatBytes = (n: number) => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)

async function loadFile(file: File) {
  busy.value = true
  fileName.value = file.name
  validationError.value = ''
  try {
    let opened: ItkOrgArchive
    try {
      opened = await readItkOrgArchive(file)
    } catch (e) {
      if (!(e instanceof ItkValidationError)) throw e
      summary.value = { orgName: file.name, exportedAt: null, size: file.size, users: 0, archivedUsers: 0, teams: 0, projects: 0, emptyProjects: 0, orgDocs: false, options: 0 }
      validationError.value = itkErrorMessage(e, t)
      return
    }
    archive.value = opened
    summary.value = summarizeOrgArchive(opened)
    const ctx = await fetchOrgContext(opened.header.manifest.exportId)
    context.value = ctx
    handle.value = ctx.resume
    const p = buildOrgPreview(opened, ctx, meId.value)
    for (const u of p.users) userChoice[u.ref] = u.choice
    for (const x of p.teams) teamChoice[x.ref] = x.choice
    for (const x of p.projects) places[x.key] = { name: x.name, prefix: x.prefix }
    preview.value = p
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

function partName(key: string): string {
  if (key === 'org') return t('views.orgTransfer.orgDocs')
  return places[key]?.name || key
}

async function start() {
  if (!archive.value || busy.value || !canStart.value) return
  busy.value = true
  runError.value = ''
  try {
    if (!handle.value) {
      handle.value = await beginOrgImport({ archive: archive.value, mapping: { users: { ...userChoice }, teams: { ...teamChoice } }, confirmDuplicate: confirmDuplicate.value })
    }
    const placed = Object.fromEntries(Object.entries(places).map(([k, v]) => [k, { name: v.name.trim(), prefix: v.prefix.trim().toUpperCase() }]))
    await runOrgImport({
      archive: archive.value, handle: handle.value, places: placed, meId: meId.value, confirmDuplicate: confirmDuplicate.value,
      onPart: (key) => { currentPart.value = key },
      onProgress: (part, done, total) => {
        progress.value = part.key === 'org'
          ? t('views.orgTransfer.runningOrgDocs', { done, total })
          : t('views.orgTransfer.running', { index: part.index, total: part.total, name: part.name, done, total2: total })
      },
    })
    finished.value = true
    currentPart.value = ''
    await dialog.alert({ message: t('views.orgTransfer.done') })
    emit('imported')
  } catch (e) {
    const error = itkErrorMessage(e, t) || t('views.issueTransfer.importFailed')
    runError.value = currentPart.value ? t('views.orgTransfer.partFailed', { name: partName(currentPart.value), error }) : error
  } finally {
    busy.value = false
  }
}

async function skip() {
  if (!handle.value || !currentPart.value || busy.value) return
  busy.value = true
  try {
    await skipOrgPart(handle.value, currentPart.value)
    runError.value = ''
    currentPart.value = ''
  } catch (e) {
    runError.value = itkErrorMessage(e, t) || t('views.issueTransfer.importFailed')
  } finally {
    busy.value = false
  }
  await start()
}

async function stop() {
  if (!handle.value || busy.value) return
  if (!(await dialog.confirm({ message: t('views.orgTransfer.stopConfirm') }))) return
  busy.value = true
  try {
    const { kept } = await abortOrgImport(handle.value)
    await dialog.alert({ message: t('views.orgTransfer.stopped', { ...kept }) })
    emit('close')
  } catch (e) {
    runError.value = itkErrorMessage(e, t) || t('views.issueTransfer.importFailed')
  } finally {
    busy.value = false
  }
}
</script>
