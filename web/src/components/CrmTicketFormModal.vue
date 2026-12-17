<template>
  <div class="ctf-overlay" :class="{ 'ctf-inline': inline }" :style="{ zIndex }" @click.self="!inline && requestClose()">
    <div class="ctf-content" :class="{ 'inline-form': inline }" :role="inline ? undefined : 'dialog'" :aria-modal="inline ? undefined : 'true'">
      <div v-if="!inline" class="ctf-header" v-drag-handle>
        <span class="ctf-header-label">{{ t(props.issue ? 'views.crm.form.editTitle' : 'views.crm.form.createTitle') }}</span>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClose()">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
        </button>
      </div>

      <div class="ctf-body" @dragover.prevent @dragenter="onDragEnter" @dragleave="onDragLeave" @drop.prevent="onDrop">
        <div v-if="isDragging" class="ctf-drop-overlay">
          <svg fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="28" height="28" v-html="actionIcon('upload')"></svg>
          <span>{{ t('views.issueRegister.dropFiles') }}</span>
        </div>
        <div class="ctf-workbench">
          <main class="ctf-main">
            <section class="card ctf-card">
              <h2 class="card-title">
                <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('folder')"></svg>
                {{ t('views.crm.account.info') }}
              </h2>
              <div class="ctf-customer-grid">
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.account') }}</label>
                  <div class="ctf-control-row">
                    <div class="flex-1 min-w-0">
                      <ComboSelect
                        :model-value="form.accountId"
                        searchable
                        :options="accountOptions"
                        :extra-options="contactHitOptions"
                        :placeholder="t('views.crm.form.accountPlaceholder')"
                        @search="onAccountSearch"
                        @update:modelValue="onAccountPick"
                      />
                    </div>
                    <button type="button" class="btn btn-outline flex-shrink-0" @click="showNewAccount = !showNewAccount">{{ t('views.crm.form.newAccount') }}</button>
                  </div>
                  <p class="ctf-hint ctf-hint-muted">{{ t('views.crm.lookup.hint') }}</p>
                  <div v-if="showNewAccount" class="ctf-inline-create">
                    <input v-model="newAccountName" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.form.accountName')" @keyup.enter="createAccount" />
                    <button type="button" class="btn btn-primary btn-sm flex-shrink-0" :disabled="!newAccountName.trim()" @click="createAccount">{{ t('common.add') }}</button>
                  </div>
                  <p v-if="!form.accountId" class="ctf-hint">{{ t('views.crm.form.accountRequired') }}</p>
                </div>

                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.contact') }}</label>
                  <div class="ctf-control-row">
                    <div class="flex-1 min-w-0">
                      <ComboSelect v-model="form.contactId" searchable :options="contactOptions" :disabled="!form.accountId" :placeholder="t('views.crm.form.contactPlaceholder')" @update:modelValue="onContactChange" />
                    </div>
                    <button type="button" class="btn btn-outline flex-shrink-0" :disabled="!form.accountId" @click="showNewContact = !showNewContact">{{ t('views.crm.form.newContact') }}</button>
                  </div>
                  <div v-if="showNewContact" class="ctf-inline-create ctf-inline-create-contact">
                    <input v-model="newContact.name" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.account.contactName')" @keyup.enter="createContact" />
                    <input v-model="newContact.phones" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.form.phonesPlaceholder')" @keyup.enter="createContact" />
                    <button type="button" class="btn btn-primary btn-sm flex-shrink-0" :disabled="!newContact.name.trim()" @click="createContact">{{ t('common.add') }}</button>
                  </div>
                  <div v-if="phoneOptions.length" class="ctf-phone-row">
                    <label class="ctf-label">{{ t('views.crm.form.contactPhone') }}</label>
                    <SegmentSelect v-model="form.contactPhone" :options="phoneOptions" />
                  </div>
                </div>
              </div>
            </section>

            <section class="card ctf-card ctf-inquiry-card">
              <div class="ctf-field-group">
                <label class="ctf-label" for="ctf-subject">{{ t('views.crm.form.subject') }}</label>
                <input id="ctf-subject" v-model="form.title" class="field w-full" :placeholder="t('views.crm.form.subjectPlaceholder')" />
              </div>
              <div class="ctf-field-group ctf-content-field">
                <label class="ctf-label">{{ t('views.crm.form.content') }}</label>
                <RichEditor ref="editorRef" v-model="form.description" :placeholder="t('views.crm.form.contentPlaceholder')" :assignees="projectAssignees" />
              </div>
              <AttachmentPicker
                ref="attachmentPickerRef"
                v-model:pending-files="pendingFiles"
                v-model:deleted-ids="deletedAttachmentIds"
                :attachments="props.issue?.attachments || []"
                :issue-id="props.issue?.id || ''"
                :max-file-mb="maxFileMb"
              />
            </section>

            <section v-if="props.issue" class="card ctf-card">
              <h2 class="card-title">
                <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('check')"></svg>
                {{ t('views.crm.form.resolutionSection') }}
              </h2>
              <div class="ctf-resolution-grid">
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.info.resolvedAt') }}</label>
                  <input v-model="form.resolvedAt" type="datetime-local" class="field w-full" />
                </div>
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.resolutionMethod') }}</label>
                  <SegmentSelect v-model="form.resolutionMethod" :options="segOptions('resolution_method')" />
                </div>
              </div>
              <div class="ctf-field-group mt-3">
                <label class="ctf-label">{{ t('views.crm.form.resolutionNote') }}</label>
                <RichEditor ref="resolutionEditorRef" v-model="form.resolutionNote" :assignees="projectAssignees" class="ctf-resolution-editor" />
              </div>
              <label class="ctf-check-row">
                <input v-model="form.misjudgedFault" type="checkbox" />
                <span>{{ t('views.crm.form.misjudgedFault') }}</span>
              </label>
            </section>
          </main>

          <aside class="ctf-side">
            <section class="panel ctf-side-panel">
              <div class="ctf-panel-head">
                <h2 class="card-title">
                  <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('crm')"></svg>
                  {{ t('views.crm.form.sectionReception') }}
                </h2>
              </div>
              <div class="ctf-panel-body">
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.receivedAt') }}</label>
                  <input v-model="form.receivedAt" type="datetime-local" class="field w-full" />
                </div>
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.channel') }}</label>
                  <SegmentSelect v-model="form.channel" :options="segOptions('channel')" />
                </div>
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.receptionType') }}</label>
                  <SegmentSelect v-model="form.receptionType" :options="segOptions('reception_type')" />
                </div>
                <div v-if="segOptions('service_type').length" class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.serviceType') }}</label>
                  <SegmentSelect v-model="form.serviceType" :options="segOptions('service_type')" />
                </div>
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.cause') }}</label>
                  <SegmentSelect v-model="form.cause" :options="segOptions('cause')" />
                </div>

                <div class="ctf-rule"></div>

                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.category') }}</label>
                  <ComboSelect
                    class="w-full"
                    :model-value="categoryPath"
                    searchable
                    :options="categoryPathOptions"
                    :placeholder="t('views.crm.form.categorySearch')"
                    @update:modelValue="onCategoryPathSelect"
                  />
                  <div class="ctf-category-cascade">
                    <ComboSelect v-model="form.catMajor" searchable :options="majorOptions" :placeholder="t('views.crm.form.major')" @update:modelValue="onMajorChange" />
                    <ComboSelect v-model="form.catMid" searchable :options="midOptions" :disabled="!form.catMajor" :placeholder="t('views.crm.form.mid')" @update:modelValue="onMidChange" />
                    <ComboSelect v-model="form.catRequest" searchable :options="requestOptions" :disabled="!form.catMid" :placeholder="t('views.crm.form.request')" />
                  </div>
                </div>
              </div>
            </section>

            <section class="panel ctf-side-panel">
              <div class="ctf-panel-body">
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.handler') }}</label>
                  <AssigneeSelect v-model="form.assigneeId" :assignees="projectAssignees" :placeholder="t('views.issueRegisterModal.placeholder.assignee')" />
                </div>
                <div class="ctf-field-group">
                  <label class="ctf-label">{{ t('views.crm.form.status') }}</label>
                  <SegmentSelect v-model="form.status" :options="statusOptions" :clearable="false" />
                </div>
              </div>
            </section>

            <!-- What this company called about last. Context for the agent while the call is live. -->
            <section v-if="form.accountId && recentTickets.length" class="panel ctf-side-panel">
              <div class="ctf-panel-head">
                <h2 class="card-title">
                  <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('list')"></svg>
                  {{ t('views.crm.lookup.recentTickets') }}
                </h2>
              </div>
              <div class="ctf-panel-body">
                <ul class="ctf-recent">
                  <li v-for="r in recentTickets" :key="r.id" class="ctf-recent-row">
                    <div class="ctf-recent-head">
                      <span class="ctf-recent-code">{{ r.code }}</span>
                      <span class="ctf-recent-date">{{ formatShortDate(r.crm?.receivedAt || r.createdAt || '') }}</span>
                    </div>
                    <div class="ctf-recent-title">{{ r.title }}</div>
                    <span class="ctf-recent-status">
                      <span v-if="statusHexMap[r.status]" class="ctf-recent-dot" :style="{ background: statusHexMap[r.status] }"></span>
                      {{ statusLabelMap[r.status] || r.status }}
                    </span>
                  </li>
                </ul>
              </div>
            </section>
          </aside>
        </div>
      </div>

      <div class="ctf-footer modal-footer">
        <button type="button" class="btn btn-text" @click="requestClose()">{{ t('common.cancel') }}</button>
        <button type="button" class="btn btn-primary" :disabled="submitting || !form.title.trim() || !form.accountId" @click="submit">
          <span v-if="submitting" class="btn-spin"></span>
          <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('save')"></svg>
          {{ t('common.save') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon, navIcon } from '@/utils/uiIcons'
import { statusLabelMap, statusHexMap, contactPhones, formatShortDate } from '@/utils/issue'
import { useIssueStore } from '@/stores/issueStore'
import { useCrmStore } from '@/stores/crmStore'
import { useModalDismiss } from '@/composables/useModalDismiss'
import { useDialog } from '@/stores/dialogStore'
import ComboSelect, { type ComboOption } from '@/components/ComboSelect.vue'
import SegmentSelect, { type SegOption } from '@/components/SegmentSelect.vue'
import AssigneeSelect from '@/components/AssigneeSelect.vue'
import RichEditor from '@/components/RichEditor.vue'
import AttachmentPicker from '@/components/AttachmentPicker.vue'
import type { Issue, Contact, ContactLookupHit, TaxonomyNode } from '@/types/issue'

// inline: embedded in a page-mode host (IssueCreateView) — renders only the form, without the
// overlay or header, and leaves ESC to the host.
const props = defineProps<{ issue?: Issue | null; projectId: string; inline?: boolean }>()
const emit = defineEmits<{ close: []; saved: [] }>()

const { t, locale } = useI18n()
const issueStore = useIssueStore()
const crmStore = useCrmStore()
const dialog = useDialog()

const submitting = ref(false)
const editorRef = ref<{ flushImages: () => Promise<string[]>; takeImageClaims: () => Record<string, string> } | null>(null)

const resolutionEditorRef = ref<{ flushImages: () => Promise<string[]>; takeImageClaims: () => Record<string, string> } | null>(null)
// ESC/overlay/cancel close — registering in modalStack makes lower ESC handlers (the detail view,
// …) yield, so nested modals don't all close at once; only the topmost handles ESC. Closing is
// ignored while a submit is in flight.
const { requestClose, zIndex } = useModalDismiss({
  onClose: () => emit('close'),
  canDismiss: () => !submitting.value,
  enabled: () => !props.inline,
})

// ── attachments (staged in the picker, applied on save) ──
const pendingFiles = ref<File[]>([])
const deletedAttachmentIds = ref<string[]>([])
const attachmentPickerRef = ref<{ addFiles: (files: File[]) => boolean } | null>(null)
// Per-project upload size limit, defaulting to 3MB when unset (the server check is authoritative).
const maxFileMb = computed(() => {
  const mb = issueStore.projects.find((p) => p.id === props.projectId)?.maxFileSizeMb
  return mb && mb > 0 ? mb : 3
})

const isDragging = ref(false)
let dragCounter = 0
const onDragEnter = (e: DragEvent) => {
  if (!e.dataTransfer?.types.includes('Files')) return
  dragCounter++
  isDragging.value = true
}
const onDragLeave = () => {
  dragCounter--
  if (dragCounter === 0) isDragging.value = false
}
const onDrop = (e: DragEvent) => {
  dragCounter = 0
  isDragging.value = false
  const files = Array.from(e.dataTransfer?.files || [])
  if (files.length) attachmentPickerRef.value?.addFiles(files)
}

const showNewAccount = ref(false)
const newAccountName = ref('')
const showNewContact = ref(false)
// phones: several numbers at once, comma-separated (a contact can hold multiple).
const newContact = ref({ name: '', phones: '' })
const contacts = ref<Contact[]>([])
// The chosen contact, fetched on its own so the intake form works with real numbers even though the
// dropdown above it only ever shows masked ones.
const selectedContact = ref<Contact | null>(null)
// Reverse-lookup hits for what is typed in the company box, and the last five tickets of whichever
// company ends up selected.
const contactHits = ref<ContactLookupHit[]>([])
const recentTickets = ref<Issue[]>([])

function nowLocal(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
function toLocalInput(iso?: string): string {
  if (!iso) return nowLocal()
  const d = new Date(iso)
  if (isNaN(d.getTime())) return nowLocal()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
// The resolved date has to be able to express "not resolved", so an empty value stays empty — never
// filled in with the current time.
function toLocalInputOrEmpty(iso?: string | null): string {
  return iso ? toLocalInput(iso) : ''
}

const form = ref({
  accountId: '',
  contactId: '',
  contactPhone: '',
  resolvedAt: '',
  receivedAt: nowLocal(),
  channel: '',
  serviceType: '',
  receptionType: '',
  catMajor: '',
  catMid: '',
  catRequest: '',
  cause: '',
  title: '',
  description: '',
  assigneeId: '',
  status: 'crm_received',
  resolutionMethod: '',
  resolutionNote: '',
  misjudgedFault: false,
})

const lbl = (l: TaxonomyNode['label']): string =>
  typeof l === 'string' ? l : (l?.[locale.value as 'ko' | 'en' | 'ja'] || (locale.value === 'ko' ? l?.ko || l?.en : l?.en || l?.ko) || '')

function taxOptions(key: string): ComboOption[] {
  const tax = crmStore.taxonomy(key)
  return (tax?.items || []).map((n) => ({ value: n.key, label: lbl(n.label), ...(n.color ? { dot: n.color } : {}) }))
}
function segOptions(key: string): SegOption[] {
  const tax = crmStore.taxonomy(key)
  return (tax?.items || []).map((n) => ({ value: n.key, label: lbl(n.label), ...(n.color ? { color: n.color } : {}) }))
}

const majorOptions = computed<ComboOption[]>(() => taxOptions('category'))
function nodeChildren(parentKey: string): TaxonomyNode[] {
  const items = crmStore.taxonomy('category')?.items || []
  return items.find((n) => n.key === parentKey)?.children || []
}
// A child category with no color of its own inherits its parent's, so a color always shows.
const majorColor = computed(() => crmStore.taxonomy('category')?.items.find((n) => n.key === form.value.catMajor)?.color || '')
const midColor = computed(() => nodeChildren(form.value.catMajor).find((n) => n.key === form.value.catMid)?.color || majorColor.value)
const midOptions = computed<ComboOption[]>(() =>
  nodeChildren(form.value.catMajor).map((n) => ({ value: n.key, label: lbl(n.label), dot: n.color || majorColor.value }))
)
const requestOptions = computed<ComboOption[]>(() => {
  const mids = nodeChildren(form.value.catMajor)
  const mid = mids.find((n) => n.key === form.value.catMid)
  return (mid?.children || []).map((n) => ({ value: n.key, label: lbl(n.label), dot: n.color || midColor.value }))
})

// ── Search across all categories ──
// Flattens every node in the tree into a "major/mid/request" path string. Because the label is the
// full path, ComboSelect's plain label substring search reaches leaf categories directly. The '/'
// separator is safe: the taxonomy key rule (^[a-z][a-z0-9_]*$) can never produce one.
const categoryPathOptions = computed<ComboOption[]>(() => {
  const out: ComboOption[] = []
  for (const major of crmStore.taxonomy('category')?.items || []) {
    const mColor = major.color || ''
    out.push({ value: `${major.key}//`, label: lbl(major.label), dot: mColor })
    for (const mid of major.children || []) {
      const dColor = mid.color || mColor
      const midLabel = `${lbl(major.label)} › ${lbl(mid.label)}`
      out.push({ value: `${major.key}/${mid.key}/`, label: midLabel, dot: dColor })
      for (const req of mid.children || []) {
        out.push({ value: `${major.key}/${mid.key}/${req.key}`, label: `${midLabel} › ${lbl(req.label)}`, dot: req.color || dColor })
      }
    }
  }
  return out
})
const categoryPath = computed(() =>
  form.value.catMajor ? `${form.value.catMajor}/${form.value.catMid}/${form.value.catRequest}` : ''
)
function onCategoryPathSelect(path: string) {
  const [major = '', mid = '', request = ''] = path.split('/')
  form.value.catMajor = major
  form.value.catMid = mid
  form.value.catRequest = request
}

const accountOptions = computed<ComboOption[]>(() =>
  crmStore.accounts.map((a) => ({ value: a.id, label: a.name }))
)

// ── Reverse lookup (IST-9) ──
// The company box also takes a phone number, a contact name or an e-mail. Those hits come from the
// server and are listed in the same dropdown; their values are prefixed so picking one is
// distinguishable from picking a company.
const CONTACT_HIT = 'contact:'
const contactHitOptions = computed<ComboOption[]>(() =>
  contactHits.value.map((h) => {
    const phone = contactPhones(h.contact)[0]
    return {
      value: `${CONTACT_HIT}${h.account.id}:${h.contact.id}`,
      label: [h.contact.name, phone, h.account.name].filter(Boolean).join(' · '),
    }
  })
)

let lookupTimer: ReturnType<typeof setTimeout> | null = null
let lookupSeq = 0
onBeforeUnmount(() => { if (lookupTimer) clearTimeout(lookupTimer) })

// Debounced so a typed phone number is one request, not one per digit.
function onAccountSearch(q: string) {
  if (lookupTimer) clearTimeout(lookupTimer)
  const term = q.trim()
  if (term.length < 2) { contactHits.value = []; return }
  const seq = ++lookupSeq
  lookupTimer = setTimeout(async () => {
    try {
      const hits = await crmStore.lookupContacts(term)
      // A slower earlier request must not overwrite a newer answer — on success or on failure.
      if (seq === lookupSeq) contactHits.value = hits
    } catch { if (seq === lookupSeq) contactHits.value = [] }
  }, 250)
}

// Picking a lookup hit means "this person, at this company", so it fills both. The contact's real
// values arrive through loadSelectedContact — the hit itself is masked, and writing a masked number
// into the form would save asterisks over the original.
async function onAccountPick(value: string) {
  contactHits.value = []
  if (!value.startsWith(CONTACT_HIT)) {
    form.value.accountId = value
    await onAccountChange(value)
    return
  }
  const [accountId = '', contactId = ''] = value.slice(CONTACT_HIT.length).split(':')
  form.value.accountId = accountId
  const seq = await onAccountChange(accountId)
  // Another selection overtook this one while the company loaded — its contact is not ours to set.
  if (seq !== accountSeq) return
  form.value.contactId = contactId
  await onContactChange(contactId)
}

// The company's five most recent tickets, shown beside the form as call context. `seq` is the
// account selection this belongs to (see onAccountChange).
async function loadRecentTickets(accountId: string, seq: number) {
  recentTickets.value = []
  if (!accountId) return
  try {
    const res = await issueStore.searchIssuesPaged({ accountId, pageSize: 5, sortBy: 'createdAt', sortOrder: 'desc' })
    if (seq === accountSeq) recentTickets.value = res.items as Issue[]
  } catch { /* context only — a failed lookup just leaves the panel out */ }
}
const contactOptions = computed<ComboOption[]>(() =>
  contacts.value.map((c) => {
    const ps = contactPhones(c)
    return { value: c.id, label: ps.length ? `${c.name} (${ps[0]})` : c.name }
  })
)
// The numbers held by the selected contact — pick the one used for this ticket. They come from the
// single-contact lookup, not from `contacts`: the list is masked, and a masked number must never be
// what gets saved onto the ticket.
const phoneOptions = computed<SegOption[]>(() =>
  contactPhones(selectedContact.value).map((p) => ({ value: p, label: p }))
)
const projectAssignees = computed(() => issueStore.getAssigneesForProject(props.projectId))
const statusOptions = computed<SegOption[]>(() =>
  issueStore.statusOptions
    .filter((k) => k.startsWith('crm_'))
    .map((k) => ({ value: k, label: statusLabelMap[k] || k, ...(statusHexMap[k] ? { color: statusHexMap[k] } : {}) }))
)

function onMajorChange() { form.value.catMid = ''; form.value.catRequest = '' }
function onMidChange() { form.value.catRequest = '' }

// Selecting a company is a chain of awaits, so each selection is numbered and every assignment made
// after an await is checked against the newest number. Without it, picking A then quickly B lets A's
// late contact list land while the form says B — and the agent then picks a contact belonging to
// another company, which is what gets saved onto the ticket.
let accountSeq = 0

// Returns this selection's sequence number so a caller continuing the chain can check it too.
async function onAccountChange(id: string): Promise<number> {
  const seq = ++accountSeq
  form.value.contactId = ''
  form.value.contactPhone = ''
  contacts.value = []
  selectedContact.value = null
  showNewContact.value = false
  if (!id) { recentTickets.value = []; return seq }
  try {
    const acc = await crmStore.getAccount(id)
    if (seq !== accountSeq) return seq
    contacts.value = acc?.contacts || []
  } catch { /* on a failed lookup, leave the contact empty */ }
  if (seq !== accountSeq) return seq
  await loadRecentTickets(id, seq)
  return seq
}

// Changing the contact resets the phone to their primary number, so a previous selection doesn't
// linger as another contact's number.
async function onContactChange(id: string) {
  const seq = accountSeq
  await loadSelectedContact(id)
  if (seq !== accountSeq) return
  form.value.contactPhone = contactPhones(selectedContact.value)[0] || ''
}

// Reads the picked contact unmasked. Selecting one person is a detail lookup, so it carries no
// reason prompt — the policy is about lists and downloads, not about working a single ticket.
async function loadSelectedContact(id: string) {
  const seq = accountSeq
  selectedContact.value = null
  if (!id || !form.value.accountId) return
  try {
    const c = await crmStore.getContact(form.value.accountId, id)
    if (seq === accountSeq) selectedContact.value = c
  } catch { /* a deleted contact leaves the phone picker empty */ }
}

async function createAccount() {
  const name = newAccountName.value.trim()
  if (!name) return
  const acc = await crmStore.createAccount({ name })
  form.value.accountId = acc.id
  newAccountName.value = ''
  showNewAccount.value = false
  await onAccountChange(acc.id)
}

// Add a contact right here mid-intake, without leaving for the company management screen.
async function createContact() {
  const name = newContact.value.name.trim()
  if (!name || !form.value.accountId) return
  const phones = newContact.value.phones.split(',').map((p) => p.trim()).filter(Boolean)
  const c = await crmStore.createContact(form.value.accountId, { name, phones })
  contacts.value.push(c)
  form.value.contactId = c.id
  // The record was just typed in here, so it is already the unmasked one — no lookup needed.
  selectedContact.value = c
  form.value.contactPhone = contactPhones(c)[0] || ''
  newContact.value = { name: '', phones: '' }
  showNewContact.value = false
}

function buildCrm(): Record<string, unknown> {
  const crm: Record<string, unknown> = {}
  if (form.value.receivedAt) crm.receivedAt = new Date(form.value.receivedAt).toISOString()
  if (form.value.channel) crm.channel = form.value.channel
  if (form.value.serviceType) crm.serviceType = form.value.serviceType
  if (form.value.receptionType) crm.receptionType = form.value.receptionType
  if (form.value.cause) crm.cause = form.value.cause
  if (form.value.contactPhone) crm.contactPhone = form.value.contactPhone
  if (form.value.catMajor || form.value.catMid || form.value.catRequest) {
    crm.category = { major: form.value.catMajor, mid: form.value.catMid, request: form.value.catRequest }
  }
  if (props.issue) {
    if (form.value.resolutionMethod) crm.resolutionMethod = form.value.resolutionMethod
    if (form.value.resolutionNote) crm.resolutionNote = form.value.resolutionNote
    crm.misjudgedFault = !!form.value.misjudgedFault
  }
  return crm
}

// Deletions and new uploads both need an issue id, so they run after the ticket is saved.
async function applyAttachments(issueId: string) {
  try {
    for (const id of deletedAttachmentIds.value) {
      await issueStore.deleteAttachment(issueId, id, props.projectId)
    }
    if (pendingFiles.value.length) {
      await issueStore.uploadAttachments(issueId, pendingFiles.value, props.projectId)
    }
    pendingFiles.value = []
    deletedAttachmentIds.value = []
  } catch (e: any) {
    dialog.alert({ message: e?.message || t('views.issueRegisterModal.errors.uploadFailedEdit') })
  }
}

async function submit() {
  // The company is required — the server rejects with 400 too, but catching it here saves a round trip.
  if (!form.value.title.trim() || !form.value.accountId) return
  submitting.value = true
  try {
    const [descriptionImageKeys, resolutionImageKeys] = await Promise.all([
      editorRef.value?.flushImages() ?? Promise.resolve([]),
      resolutionEditorRef.value?.flushImages() ?? Promise.resolve([]),
    ])
    const imageClaims = { ...editorRef.value?.takeImageClaims(), ...resolutionEditorRef.value?.takeImageClaims() }
    const payload = {
      title: form.value.title,
      description: form.value.description,
      editorImageKeys: [...(props.issue?.editorImageKeys ?? []), ...descriptionImageKeys, ...resolutionImageKeys],
      ...(Object.keys(imageClaims).length ? { editorImageClaims: imageClaims } : {}),
      projectId: props.projectId,
      accountId: form.value.accountId,
      contactId: form.value.contactId || '',
      assigneeId: form.value.assigneeId || '',
      assigneeIds: form.value.assigneeId ? [form.value.assigneeId] : [],
      status: form.value.status,
      crm: buildCrm(),
    } as any
    // The resolved date is editable only on the edit screen — on create the server records it from
    // the status transition.
    if (props.issue) payload.resolvedAt = form.value.resolvedAt ? new Date(form.value.resolvedAt).toISOString() : null
    if (props.issue) {
      await issueStore.updateIssue(props.issue.id, payload)
      await applyAttachments(props.issue.id)
    } else {
      const created = await issueStore.addIssue(payload)
      if (created) await applyAttachments(created.id)
    }
    emit('saved')
    emit('close')
  } finally {
    submitting.value = false
  }
}

onMounted(async () => {
  await Promise.all([crmStore.loadAccounts(), crmStore.loadTaxonomies()])
  const i = props.issue
  if (i) {
    form.value.accountId = i.accountId || ''
    form.value.contactId = i.contactId || ''
    form.value.receivedAt = toLocalInput(i.crm?.receivedAt || i.createdAt)
    form.value.channel = i.crm?.channel || ''
    form.value.serviceType = i.crm?.serviceType || ''
    form.value.receptionType = i.crm?.receptionType || ''
    form.value.catMajor = i.crm?.category?.major || ''
    form.value.catMid = i.crm?.category?.mid || ''
    form.value.catRequest = i.crm?.category?.request || ''
    form.value.cause = i.crm?.cause || ''
    form.value.title = i.title || ''
    form.value.description = i.description || ''
    form.value.assigneeId = i.assigneeId || (i.assigneeIds?.[0] ?? '')
    form.value.status = i.status || 'crm_received'
    form.value.resolutionMethod = i.crm?.resolutionMethod || ''
    form.value.resolutionNote = i.crm?.resolutionNote || ''
    form.value.misjudgedFault = !!i.crm?.misjudgedFault
    form.value.resolvedAt = toLocalInputOrEmpty(i.resolvedAt)
    // onAccountChange clears the contact selection, so restore the original value after the company
    // loads.
    if (form.value.accountId) {
      await onAccountChange(form.value.accountId)
      form.value.contactId = i.contactId || ''
      form.value.contactPhone = i.crm?.contactPhone || ''
      await loadSelectedContact(form.value.contactId)
    }
  }
})
</script>

<style scoped>
/* Hallmark · pre-emit critique: P4 H5 E4 S5 R5 V4
 * genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app
 * contrast: pass (40–41) · tokens: pass (48) · responsive: static pass (49–57)
 */
.ctf-drop-overlay {
  position: absolute; inset: 0;
  z-index: 50;
  display: flex; flex-direction: column;
  align-items: center; justify-content: center;
  gap: 10px;
  background: rgba(var(--primary-rgb), 0.08);
  backdrop-filter: blur(4px);
  border: 2px dashed var(--primary-400);
  border-radius: var(--radius-lg);
  color: var(--primary-500);
  font-size: var(--text-sm);
  font-weight: 500;
  pointer-events: none;
}

.ctf-overlay {
  position: fixed; inset: 0;
  background: var(--overlay-strong);
  display: flex; justify-content: center; align-items: center;
  padding: var(--space-4);
}
.ctf-content {
  background: var(--neutral-0);
  border-radius: var(--radius-xl);
  width: 100%; max-width: 1080px; max-height: 92dvh;
  overflow: hidden;
  display: flex; flex-direction: column;
  box-shadow: var(--shadow-xl);
  border: 1px solid var(--neutral-100);
}
/* Page mode (IssueCreateView): strip the overlay, background and shadow and fill the host area. */
.ctf-overlay.ctf-inline {
  position: static; inset: auto; z-index: auto;
  padding: 0; background: none;
  align-items: stretch; height: 100%;
}
.ctf-overlay.ctf-inline .ctf-content {
  max-width: none; max-height: none; height: 100%;
  border: none; border-radius: 0; box-shadow: none; background: none;
}
.ctf-overlay.ctf-inline .ctf-body { padding: 0; background: transparent; }
.ctf-overlay.ctf-inline .ctf-footer {
  position: sticky;
  bottom: calc(var(--space-5) * -1);
  z-index: 100;
  padding: var(--space-3) 0;
  background: var(--neutral-0);
}
.ctf-header {
  display: flex; justify-content: space-between; align-items: center;
  padding: var(--space-3);
  border-bottom: 1px solid var(--neutral-50);
  flex-shrink: 0;
}
.ctf-header-label { font-size: var(--text-sm); font-weight: 500; color: var(--neutral-500); }
.modal-close {
  display: inline-flex; background: transparent; border: 0; cursor: pointer;
  color: var(--neutral-500); padding: 4px; border-radius: var(--radius-md); flex-shrink: 0;
}
.modal-close:hover { background: var(--neutral-100); }
.ctf-body {
  flex: 1; min-height: 0; overflow-y: auto;
  padding: var(--space-5);
  background: var(--neutral-25);
  position: relative; /* anchor for the drag-and-drop overlay */
}
.ctf-footer {
  display: flex; justify-content: flex-end; gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  flex-shrink: 0;
}
.ctf-workbench {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(280px, .72fr);
  align-items: start;
  gap: var(--space-4);
}
.ctf-main,
.ctf-side {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.ctf-card { box-shadow: none; }
.ctf-card > .card-title { margin-bottom: var(--space-4); }
.ctf-panel-head .card-title { margin-bottom: 0; }
.ctf-customer-grid,
.ctf-resolution-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}
.ctf-field-group { min-width: 0; }
.ctf-field-group + .ctf-field-group { margin-top: var(--space-3); }
.ctf-customer-grid > .ctf-field-group + .ctf-field-group,
.ctf-resolution-grid > .ctf-field-group + .ctf-field-group { margin-top: 0; }
.ctf-label {
  display: block;
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
  margin-bottom: var(--space-1);
}
.ctf-hint { margin: var(--space-1) 0 0; font-size: var(--text-xs); color: var(--danger-dark); }
.ctf-hint-muted { color: var(--neutral-500); }
.ctf-recent { display: flex; flex-direction: column; gap: var(--space-3); margin: 0; padding: 0; list-style: none; }
.ctf-recent-row { min-width: 0; }
.ctf-recent-row + .ctf-recent-row { border-top: 1px solid var(--neutral-100); padding-top: var(--space-3); }
.ctf-recent-head { display: flex; align-items: baseline; justify-content: space-between; gap: var(--space-2); }
.ctf-recent-code { font-size: var(--text-xs); font-weight: 600; color: var(--primary-600); }
.ctf-recent-date { font-size: var(--text-xs); color: var(--neutral-400); }
.ctf-recent-title {
  margin-top: 2px;
  font-size: var(--text-sm);
  color: var(--neutral-800);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.ctf-recent-status {
  display: inline-flex; align-items: center; gap: var(--space-1);
  margin-top: var(--space-1);
  font-size: var(--text-xs); color: var(--neutral-500);
}
.ctf-recent-dot { width: 7px; height: 7px; border-radius: var(--radius-full); }
.ctf-control-row,
.ctf-inline-create {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.ctf-inline-create { margin-top: var(--space-2); }
.ctf-phone-row { margin-top: var(--space-3); }
.ctf-inquiry-card {
  display: flex;
  min-height: 340px;
  flex-direction: column;
}
.ctf-content-field {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
}
.ctf-content-field :deep(.editor-content) {
  min-height: 220px;
  max-height: none;
}
.ctf-resolution-editor :deep(.editor-content) {
  min-height: 120px;
  max-height: 240px;
}
.ctf-side-panel { overflow: visible; box-shadow: none; }
.ctf-panel-head {
  padding: var(--space-4);
  border-bottom: 1px solid var(--neutral-100);
}
.ctf-panel-body { padding: var(--space-4); }
.ctf-rule {
  height: 1px;
  margin: var(--space-4) 0;
  background: var(--neutral-100);
}
.ctf-category-cascade {
  display: grid;
  gap: var(--space-2);
  margin-top: var(--space-2);
}
.ctf-check-row {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-3);
  color: var(--neutral-700);
  font-size: var(--text-sm);
  cursor: pointer;
}
.ctf-check-row input { accent-color: var(--primary-600); }

@media (max-width: 60rem) {
  .ctf-content { max-width: 760px; }
  .ctf-workbench { grid-template-columns: minmax(0, 1fr); }
  .ctf-side { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; }
}

@media (max-width: 48rem) {
  .ctf-overlay { align-items: stretch; padding: 0; }
  .ctf-content { max-height: 100dvh; border: 0; border-radius: 0; }
  .ctf-body { padding: var(--space-3); }
  .ctf-customer-grid,
  .ctf-resolution-grid,
  .ctf-side { grid-template-columns: minmax(0, 1fr); }
  .ctf-customer-grid > .ctf-field-group + .ctf-field-group,
  .ctf-resolution-grid > .ctf-field-group + .ctf-field-group { margin-top: var(--space-3); }
  .ctf-inline-create-contact { flex-wrap: wrap; }
  .ctf-inline-create-contact .field { flex-basis: 100%; }
}

@media (max-width: 30rem) {
  .ctf-control-row { align-items: stretch; flex-direction: column; }
  .ctf-control-row .btn { align-self: flex-start; }
  .ctf-inline-create { align-items: stretch; flex-wrap: wrap; }
}
</style>
