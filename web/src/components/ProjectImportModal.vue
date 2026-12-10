<template>
  <BaseModal teleport width="720px" :title="t('views.projectTransfer.importTitle')" :closable="!busy" :dirty="!!summary && !finished" @close="emit('close')">
    <template v-if="!summary">
      <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.projectTransfer.importHint') }}</p>
      <label class="flex flex-col items-center gap-2 p-6 rounded-md border border-dashed border-neutral-300 cursor-pointer text-sm text-neutral-600" @dragover.prevent @drop.prevent="onDrop">
        <input type="file" accept=".itk" class="hidden" :disabled="busy" @change="onPick" />
        <span>{{ fileName || t('views.issueTransfer.pickFile') }}</span>
        <span v-if="busy" class="text-xs text-neutral-500">{{ t('views.issueTransfer.reading') }}</span>
      </label>
    </template>

    <template v-else>
      <section class="mb-4 text-sm text-neutral-700" data-test="file-summary">
        <div class="font-semibold">{{ summary.projectName }} <code class="text-xs">{{ summary.prefix }}</code></div>
        <div class="text-xs text-neutral-500 mt-1">
          {{ t('views.issueTransfer.fileFormat', { version: String(summary.formatVersion), kind: String(summary.kind), size: formatBytes(summary.totalBytes) }) }}
          <template v-if="summary.orgName"> · {{ summary.orgName }}</template>
          <template v-if="summary.exportedAt"> · {{ formatDate(summary.exportedAt) }}</template>
        </div>
        <div class="text-xs text-neutral-500 mt-1">{{ t('views.projectTransfer.summary', { ...summary }) }}</div>
        <div v-if="summary.crm" class="text-xs text-neutral-500 mt-1" data-test="crm-summary">{{ t('views.projectTransfer.crmSummary', { ...summary.crm }) }}</div>
        <div v-if="summary.documents" class="text-xs text-neutral-500 mt-1" data-test="documents">{{ t('views.projectTransfer.documentsSummary', { ...summary.documents }) }}</div>
        <p class="m-0 mt-2 text-xs text-neutral-500" data-test="not-included">{{ t('views.projectTransfer.notIncluded') }}</p>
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
          <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.projectTransfer.targetTitle') }}</div>
          <label v-if="canCreate" class="flex items-center gap-2 py-1 text-sm text-neutral-700 cursor-pointer">
            <input v-model="targetMode" type="radio" value="new" /> {{ t('views.projectTransfer.targetNew') }}
          </label>
          <div v-if="targetMode === 'new'" class="flex gap-2 py-1">
            <input v-model="newName" class="field flex-1" :placeholder="t('views.projectTransfer.namePlaceholder')" data-test="new-name" />
            <input v-model="newPrefix" class="field w-32" :placeholder="t('views.projectTransfer.prefixPlaceholder')" data-test="new-prefix" />
          </div>
          <div v-if="targetMode === 'new'" class="py-1">
            <select v-model="accessChoice" class="field w-full" data-test="access">
              <option value="">{{ t('views.projectTransfer.accessPick') }}</option>
              <option v-for="team in issueStore.teams" :key="team.id" :value="team.id">{{ team.name }}</option>
              <option :value="ORG_WIDE">{{ t('views.projectTransfer.accessOrgWide') }}</option>
            </select>
            <p v-if="accessChoice === ORG_WIDE" class="m-0 mt-1 text-xs text-neutral-500" data-test="org-wide-hint">{{ t('views.projectTransfer.accessOrgWideHint') }}</p>
          </div>
          <label class="flex items-center gap-2 py-1 text-sm text-neutral-700 cursor-pointer">
            <input v-model="targetMode" type="radio" value="existing" /> {{ t('views.projectTransfer.targetExisting') }}
          </label>
          <select v-if="targetMode === 'existing'" v-model="existingId" class="field w-full" data-test="existing">
            <option value="">{{ t('views.projectTransfer.pickProject') }}</option>
            <option v-for="p in existingProjects" :key="p.id" :value="p.id">{{ p.name }} ({{ p.prefix }})</option>
          </select>
          <p v-if="targetProblem" class="m-0 mt-1 text-xs text-danger" data-test="target-problem">{{ targetProblem }}</p>
          <label v-if="widensAccess && !targetProblem" class="flex items-start gap-2 mt-2 p-2 rounded-md bg-warning-light text-xs text-neutral-800 cursor-pointer" data-test="widen">
            <input v-model="confirmWiden" type="checkbox" class="mt-[2px]" /> {{ t('views.projectTransfer.widenConfirm') }}
          </label>
          <p class="m-0 mt-1 text-xs text-neutral-500">{{ t('views.projectTransfer.settingsHint') }}</p>
        </section>

        <template v-if="preview && !resume">
          <section v-if="context?.duplicates.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800">
            <div class="font-semibold">{{ t('views.issueTransfer.duplicateTitle') }}</div>
            <ul class="m-0 mt-1 pl-4 text-xs">
              <li v-for="(d, i) in context.duplicates" :key="i">{{ d.visible ? d.projectName : t('views.issueTransfer.duplicateHidden') }}</li>
            </ul>
            <label class="flex items-center gap-2 mt-2 cursor-pointer"><input v-model="confirmDuplicate" type="checkbox" /> {{ t('views.issueTransfer.duplicateConfirm') }}</label>
          </section>

          <section v-if="preview.oversizedFiles.length" class="mb-4 p-3 rounded-md bg-warning-light text-sm text-neutral-800">
            <div class="font-semibold">{{ t('views.issueTransfer.skippedTitle') }}</div>
            <ul class="m-0 mt-1 pl-4 text-xs max-h-20 overflow-y-auto">
              <li v-for="f in preview.oversizedFiles" :key="f.name">{{ f.name }} ({{ formatBytes(f.size) }})</li>
            </ul>
          </section>

          <section v-if="preview.accounts.length" class="mb-4" data-test="accounts">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.projectTransfer.accountsTitle') }}</div>
            <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.projectTransfer.accountsHint') }}</p>
            <div class="max-h-60 overflow-y-auto">
              <div v-for="a in preview.accounts" :key="a.ref" class="flex items-center gap-2 py-1 text-sm">
                <div class="flex-1 min-w-0">
                  <div class="truncate text-neutral-800">{{ a.name }}</div>
                  <div class="text-xs text-neutral-500">{{ t('views.projectTransfer.accountContacts', { count: a.contacts }) }}<template v-if="a.matchedAccountId"> · {{ t('views.projectTransfer.accountSameName') }}</template></div>
                </div>
                <select v-model="accountChoice[a.ref]" class="field w-56 shrink-0" :data-test="`account-${a.ref}`">
                  <option v-if="!a.matchedAccountId" value="">{{ t('views.projectTransfer.accountCreate') }}</option>
                  <option v-for="x in preview.existingAccounts" :key="x.id" :value="x.id">{{ t('views.projectTransfer.accountJoin', { name: x.name }) }}</option>
                </select>
              </div>
            </div>
          </section>

          <DocVisibilityChoice v-if="summary.documents" v-model="docVisibility" :counts="summary.documents.visibility" :teams="issueStore.teams" />

          <section v-if="preview.people.length" class="mb-4">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.peopleTitle') }}</div>
            <p class="m-0 mb-2 text-xs text-neutral-500">{{ t('views.issueTransfer.peopleHint') }}</p>
            <div class="max-h-60 overflow-y-auto">
              <div v-for="p in preview.people" :key="p.ref" class="flex items-center gap-2 py-1 text-sm">
                <div class="flex-1 min-w-0">
                  <div class="truncate text-neutral-800">{{ p.name || p.email || t('views.issueTransfer.unnamedPerson') }}</div>
                  <div class="truncate text-xs text-neutral-500">{{ p.email }}<template v-if="p.email && p.roles.length"> · </template>{{ p.roles.map(roleLabel).join(', ') }}</div>
                  <div v-if="p.matchedBy" class="text-xs text-neutral-500" data-test="suggested-by">{{ t(`views.issueTransfer.matched_${p.matchedBy}`) }}</div>
                </div>
                <select v-model="mapping.users[p.ref]" class="field w-56 shrink-0">
                  <option value="">{{ t('views.issueTransfer.leaveEmpty') }}</option>
                  <option v-for="m in preview.options.members" :key="m.userId" :value="m.userId">{{ m.name }}{{ m.email ? ` (${m.email})` : '' }}</option>
                </select>
              </div>
            </div>
          </section>

          <section v-if="unknownGroups.length" class="mb-2">
            <div class="text-xs font-semibold text-neutral-600 mb-1">{{ t('views.issueTransfer.valuesTitle') }}</div>
            <div v-for="group in unknownGroups" :key="group.kind">
              <div v-for="u in group.items" :key="u.key" class="flex items-center gap-2 py-1 text-sm">
                <div class="flex-1 min-w-0 truncate"><span class="text-xs text-neutral-500 mr-2">{{ t(`views.issueTransfer.kind_${group.kind}`) }}</span>{{ u.key }} <span class="text-xs text-neutral-500">({{ u.count }})</span></div>
                <select v-model="mapping[group.kind][u.key]" class="field w-56 shrink-0">
                  <option v-if="group.kind === 'customField'" value="">{{ t('views.issueTransfer.dropField') }}</option>
                  <option v-for="o in preview.options[group.kind]" :key="o.key" :value="o.key">{{ o.label }}</option>
                </select>
              </div>
            </div>
          </section>

          <section v-if="preview.options.resolution.length" class="mb-2 flex items-center gap-2 py-1 text-sm">
            <div class="flex-1 min-w-0 text-neutral-700">{{ t('views.issueTransfer.defaultResolution') }}</div>
            <select v-model="mapping.defaultResolution" class="field w-56 shrink-0">
              <option v-for="o in preview.options.resolution" :key="o.key" :value="o.key">{{ o.label }}</option>
            </select>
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
          <div class="text-xs mt-1">{{ t('views.projectTransfer.retryHint') }}</div>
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
// Importing a project file. As with one issue, the file is read and checked here and the server is
// asked only about the target. A run that stops can be continued or undone from this same dialog.
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseModal from '@/components/BaseModal.vue'
import DocVisibilityChoice from '@/components/DocVisibilityChoice.vue'
import type { DocVisibilityChoice as DocVisibility } from '@/utils/itkDocs'
import { useDialog } from '@/stores/dialogStore'
import { useAuthStore } from '@/stores/authStore'
import { useIssueStore } from '@/stores/issueStore'
import { readItkProjectArchive, type ItkProjectArchive } from '@/utils/itkArchive'
import {
  abortProjectImport, beginProjectImport, buildProjectPreview, fetchProjectContext, resumeProjectImport, runProjectImport, summarizeProjectArchive, validateProjectArchive,
  type ProjectFileSummary, type ProjectImportContext, type ProjectPreview, type ProjectTarget,
} from '@/utils/itkProject'
import type { ImportMapping, ImportMember, PersonalDataMode } from '@/utils/itkTransfer'
import { itkErrorMessage } from '@/utils/itkErrorMessage'

const emit = defineEmits<{ close: []; imported: [projectId: string] }>()

const { t, te } = useI18n()
const dialog = useDialog()
const auth = useAuthStore()
const issueStore = useIssueStore()

const archive = ref<ItkProjectArchive | null>(null)
const fileName = ref('')
const summary = ref<ProjectFileSummary | null>(null)
const validationError = ref('')
const context = ref<ProjectImportContext | null>(null)
const preview = ref<ProjectPreview | null>(null)
const resume = computed(() => context.value?.resume || null)
const busy = ref(false)
const finished = ref(false)
const confirmDuplicate = ref(false)
const runError = ref('')
const progress = ref('')
const handle = ref<{ token: string } | null>(null)

const canCreate = computed(() => auth.isMaster)
const targetMode = ref<'new' | 'existing'>(auth.isMaster ? 'new' : 'existing')
const newName = ref('')
const newPrefix = ref('')
const existingId = ref('')
const ORG_WIDE = '__org__'
const accessChoice = ref('')
const confirmWiden = ref(false)
const docVisibility = ref<DocVisibility>({ org: { mode: 'org' }, team: { mode: 'private' } })
// Tickets go into a CRM project, and a CRM project takes only tickets.
const fileTemplate = computed<'crm' | 'default'>(() => (archive.value?.payload.project?.template === 'crm' ? 'crm' : 'default'))
const existingProjects = computed(() => issueStore.projects.filter((p) => (p.template === 'crm') === (fileTemplate.value === 'crm')))
// A company the file names: an existing account id to join, or '' to create it.
const accountChoice = reactive<Record<string, string>>({})

const mapping = reactive<ImportMapping>({ users: {}, status: {}, type: {}, priority: {}, resolution: {}, customField: {}, defaultResolution: '' })
const personalModes: PersonalDataMode[] = ['name_only', 'name_email', 'anonymize']
const personalData = ref<PersonalDataMode>('name_only')
const unmappedCount = computed(() => (preview.value?.people || []).filter((p) => !mapping.users[p.ref]).length)

type UnknownKind = 'status' | 'type' | 'priority' | 'resolution' | 'customField'
const unknownGroups = computed(() => {
  const u = preview.value?.unknown
  if (!u) return []
  return (['status', 'type', 'priority', 'resolution', 'customField'] as UnknownKind[]).map((kind) => ({ kind, items: u[kind] })).filter((g) => g.items.length)
})

const target = computed<ProjectTarget | null>(() => {
  if (targetMode.value === 'new') {
    if (!newName.value || !newPrefix.value) return null
    const access = accessChoice.value === ORG_WIDE ? { orgWide: true } : accessChoice.value ? { teamId: accessChoice.value } : {}
    return { mode: 'new', name: newName.value, prefix: newPrefix.value, ...access }
  }
  return existingId.value ? { mode: 'existing', projectId: existingId.value } : null
})

const targetProblem = computed(() => {
  const c = context.value?.target
  if (!c || !target.value) return ''
  if (c.mode === 'new') {
    if (c.prefixValid === false) return t('views.projectTransfer.prefixInvalid')
    if (c.prefixTaken) return t('views.projectTransfer.prefixTaken')
    if (c.nameTaken) return t('views.projectTransfer.nameTaken')
    return ''
  }
  if (!c.empty) return t('views.projectTransfer.notEmpty')
  return c.isPublic ? t('views.projectTransfer.targetPublic') : ''
})

const widensAccess = computed(() => context.value?.target.mode === 'existing' && archive.value?.payload.project.confidential === true && context.value.target.confidential === false)

const canStart = computed(() => {
  if (!summary.value || validationError.value || finished.value) return false
  if (resume.value || handle.value) return true
  if (!preview.value || !target.value || targetProblem.value) return false
  if (targetMode.value === 'new' && !accessChoice.value) return false
  if (widensAccess.value && !confirmWiden.value) return false
  if (context.value?.duplicates.length && !confirmDuplicate.value) return false
  return unknownGroups.value.every((g) => g.kind === 'customField' || g.items.every((u) => !!mapping[g.kind][u.key]))
})
const canAbort = computed(() => !finished.value && (!!resume.value || !!handle.value))

const formatDate = (iso: string) => new Date(iso).toLocaleString()
const formatBytes = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`)
const roleLabel = (role: string) => (te(`views.issueTransfer.role_${role}`) ? t(`views.issueTransfer.role_${role}`) : role)

// The members the client already holds, plus the importer, who may not be one (a platform admin).
function currentMembers(): ImportMember[] {
  const members = issueStore.assignees
    .filter((a) => a.active !== false && !a.withdrawn && a.actorType === 'human')
    .map((a) => ({ userId: a.id, name: a.name || a.id, email: a.email || (a.id.includes('@') ? a.id : '') }))
  const me = auth.currentUser
  if (me?.userId && !members.some((m) => m.userId === me.userId)) members.unshift({ userId: me.userId, name: me.name || me.userId, email: '' })
  return members
}

function seedMapping(p: ProjectPreview) {
  for (const person of p.people) if (!(person.ref in mapping.users)) mapping.users[person.ref] = person.matchedUserId || ''
  const pick = (kind: Exclude<UnknownKind, 'customField'>, fallback: string) => {
    const opts = p.options[kind]
    const def = opts.find((o) => o.key === fallback)?.key || opts[0]?.key || ''
    for (const u of p.unknown[kind]) if (!mapping[kind][u.key]) mapping[kind][u.key] = def
  }
  pick('status', 'backlog')
  pick('type', 'task')
  pick('priority', 'medium')
  pick('resolution', 'fixed')
  for (const u of p.unknown.customField) if (!(u.key in mapping.customField)) mapping.customField[u.key] = ''
  mapping.defaultResolution ||= p.options.resolution[0]?.key || ''
}

// Asks only about the chosen target. What is in the file stays here.
async function refreshContext() {
  if (!archive.value || validationError.value) return
  const t0 = target.value ?? (targetMode.value === 'existing' ? null : { mode: 'new' as const, name: newName.value || '-', prefix: newPrefix.value || 'X' })
  if (!t0) { preview.value = null; return }
  try {
    const result = await fetchProjectContext(t0, archive.value.payload.manifest.exportId, Number(archive.value.payload.project.maxFileSizeMb) || 0, fileTemplate.value)
    context.value = result
    const p = buildProjectPreview(archive.value, result, currentMembers(), auth.currentUser?.userId || '')
    seedMapping(p)
    for (const a of p.accounts) if (!(a.ref in accountChoice)) accountChoice[a.ref] = a.matchedAccountId
    preview.value = p
  } catch (e) {
    await dialog.alert({ message: itkErrorMessage(e, t) || t('views.issueTransfer.readFailed') })
  }
}

let timer: ReturnType<typeof setTimeout> | undefined
watch([targetMode, newName, newPrefix, existingId], () => {
  clearTimeout(timer)
  timer = setTimeout(() => void refreshContext(), 300)
})

async function loadFile(file: File) {
  busy.value = true
  fileName.value = file.name
  validationError.value = ''
  try {
    const parsed = await readItkProjectArchive(file)
    archive.value = parsed
    summary.value = summarizeProjectArchive(parsed)
    try {
      validateProjectArchive(parsed)
    } catch (e) {
      validationError.value = itkErrorMessage(e, t)
      return
    }
    newName.value = String(parsed.payload.project.name || '')
    newPrefix.value = String(parsed.payload.project.prefix || '')
    // The prefill above trips the watcher; this one call covers it.
    await nextTick()
    clearTimeout(timer)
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
    // The server's own record of how far it got decides where this continues.
    const job = resume.value || handle.value
      ? await resumeProjectImport(exportId)
      : await beginProjectImport({ archive: archive.value, target: target.value!, mapping: fileTemplate.value === 'crm' ? { ...mapping, accounts: { ...accountChoice } } : mapping, confirmDuplicate: confirmDuplicate.value, personalData: personalData.value, confirmWiden: confirmWiden.value, docVisibility: docVisibility.value })
    handle.value = job
    const result = await runProjectImport(archive.value, job, (stage, done, total) => { progress.value = t(`views.projectTransfer.progress_${stage}`, { done, total }) })
    finished.value = true
    emit('imported', result.projectId)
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
    const { keptProject } = await abortProjectImport(token)
    if (keptProject) await dialog.alert({ message: t('views.projectTransfer.keptProject') })
    emit('close')
  } catch (e) {
    runError.value = itkErrorMessage(e, t) || t('views.issueTransfer.importFailed')
  } finally {
    busy.value = false
  }
}
</script>
