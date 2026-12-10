<template>
  <!-- The host (.content) supplies horizontal padding and height, so both panels are full-height. Left: the list (panel), right: details (a card split three ways). -->
  <div class="crm-accounts-workbench">
    <!-- Left: company list -->
    <aside class="panel crm-account-rail">
      <div class="crm-account-rail-head">
        <input v-model="keyword" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.account.searchPlaceholder')" />
        <!-- Exporting the customer list is a personal-data download: it always goes through the reason prompt. -->
        <button type="button" class="btn btn-outline btn-sm icon-only flex-shrink-0" :title="t('privacy.exportContacts')" :aria-label="t('privacy.exportContacts')" @click="exportOpen = true">
          <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('download')"></svg>
        </button>
        <button type="button" class="btn btn-primary btn-sm flex-shrink-0" @click="startCreate">{{ t('views.crm.account.new') }}</button>
      </div>
      <div v-if="creating" class="crm-account-create">
        <input v-model="newName" class="field field-sm w-full" :placeholder="t('views.crm.form.accountName')" @keyup.enter="createAccount" />
        <div class="flex gap-2 mt-2">
          <button type="button" class="btn btn-primary btn-sm" :disabled="!newName.trim()" @click="createAccount">{{ t('common.add') }}</button>
          <button type="button" class="btn btn-text btn-sm" @click="creating = false">{{ t('common.cancel') }}</button>
        </div>
      </div>
      <ul class="crm-account-list">
        <li v-for="a in filteredAccounts" :key="a.id">
          <button
            type="button"
            class="dropdown-item crm-account-row"
            :class="{ selected: a.id === selectedId }"
            @click="selectAccount(a.id)"
          >
            <span class="crm-account-row-name">{{ a.name }}</span>
            <svg class="crm-account-row-chevron" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('chevron-right')"></svg>
          </button>
        </li>
        <li v-if="!filteredAccounts.length" class="ui-empty">{{ t('views.crm.account.empty') }}</li>
      </ul>
    </aside>

    <!-- Right: details (split cards) -->
    <section v-if="selected" class="crm-account-detail">
      <!-- Company info -->
      <div class="card crm-account-card" :class="{ 'sec-collapsed': isSecCollapsed('info') }">
        <div class="card-head sec-head">
          <h2 class="card-title sec-toggle" @click="toggleSec('info')">
            <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('folder')"></svg>
            {{ t('views.crm.account.info') }}
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <div v-if="!editingAccount" class="flex gap-1">
            <button type="button" class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEditAccount">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('edit')"></svg>
            </button>
            <button type="button" class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" @click="removeAccount">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('trash')"></svg>
            </button>
          </div>
        </div>

        <!-- View -->
        <template v-if="!editingAccount">
          <div class="crm-account-name">{{ selected.name }}</div>
          <p class="crm-account-memo" :class="{ 'is-empty': !selected.memo }">{{ selected.memo || t('views.crm.account.noMemo') }}</p>
        </template>
        <!-- Edit -->
        <template v-else>
          <label class="block text-xs font-semibold text-neutral-600 mb-1">{{ t('views.crm.form.accountName') }}</label>
          <input v-model="accBuf.name" class="field w-full mb-3" />
          <label class="block text-xs font-semibold text-neutral-600 mb-1">{{ t('views.crm.account.memo') }}</label>
          <textarea v-model="accBuf.memo" class="field w-full" rows="2"></textarea>
          <!-- The card edit form uses .field density (32px) — buttons match with the default .btn (32px). -->
          <div class="flex justify-end gap-2 mt-3">
            <button type="button" class="btn btn-text" @click="editingAccount = false">{{ t('common.cancel') }}</button>
            <button type="button" class="btn btn-primary" :disabled="!accBuf.name.trim()" @click="saveAccountEdit">{{ t('common.save') }}</button>
          </div>
        </template>
      </div>

      <!-- Contact -->
      <div class="card crm-account-card" :class="{ 'sec-collapsed': isSecCollapsed('contacts') }">
        <div class="card-head sec-head">
          <h2 class="card-title sec-toggle" @click="toggleSec('contacts')">
            <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('users')"></svg>
            {{ t('views.crm.account.contacts') }} <span class="card-count">{{ contacts.length }}</span>
            <span v-if="contactsMasked" class="crm-mask-badge">{{ t('privacy.maskedBadge') }}</span>
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <!-- The list is masked; the originals are one audited click away, with a reason. -->
          <button v-if="contactsMasked && contacts.length" type="button" class="btn btn-text btn-sm" @click="revealOpen = true">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('eye')"></svg>
            {{ t('privacy.reveal') }}
          </button>
        </div>
        <div class="flex flex-col gap-1 mt-2">
          <template v-for="c in contacts" :key="c.id">
            <!-- Edit contact — name and phone on one row, email on the next (beside the action buttons). -->
            <div v-if="editingContactId === c.id" class="crm-contact-editor">
              <div class="crm-contact-fields">
                <input v-model="contactBuf.name" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.account.contactName')" />
                <input v-model="contactBuf.phones" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.form.phonesPlaceholder')" />
              </div>
              <div class="crm-contact-fields">
                <input v-model="contactBuf.email" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.account.email')" />
                <button type="button" class="btn btn-primary btn-sm flex-shrink-0" :disabled="!contactBuf.name.trim()" @click="saveContactEdit(c)">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
                  {{ t('common.save') }}
                </button>
                <button type="button" class="btn btn-text btn-sm flex-shrink-0" @click="editingContactId = ''">{{ t('common.cancel') }}</button>
              </div>
            </div>
            <!-- Contact View -->
            <div v-else class="crm-contact-row">
              <span class="text-sm text-neutral-800 font-medium">{{ c.name }}</span>
              <span v-if="contactPhones(c).length" class="text-xs text-neutral-500">{{ contactPhones(c).join(' · ') }}</span>
              <span v-if="c.email" class="text-xs text-neutral-500 truncate">{{ c.email }}</span>
              <div class="ml-auto flex gap-1 flex-shrink-0">
                <button type="button" class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEditContact(c)">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
                </button>
                <button type="button" class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" @click="removeContact(c)">
                  <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
                </button>
              </div>
            </div>
          </template>
          <div v-if="!contacts.length" class="ui-empty">{{ t('views.crm.account.noContacts') }}</div>
        </div>
        <!-- Add contact — the same two-row layout as the edit form (name/phone, then email/actions). -->
        <form class="crm-contact-add" @submit.prevent="addContact">
          <div class="crm-contact-fields">
            <input v-model="newContact.name" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.account.contactName')" />
            <input v-model="newContact.phones" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.form.phonesPlaceholder')" />
          </div>
          <div class="crm-contact-fields">
            <input v-model="newContact.email" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.account.email')" />
            <button type="submit" class="btn btn-primary btn-sm flex-shrink-0" :disabled="!newContact.name.trim()">{{ t('common.add') }}</button>
          </div>
        </form>
      </div>

      <!-- Inquiry history -->
      <div class="card crm-account-card" :class="{ 'sec-collapsed': isSecCollapsed('history') }">
        <h2 class="card-title sec-head sec-toggle" @click="toggleSec('history')">
          <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('list')"></svg>
          {{ t('views.crm.account.history') }}
        <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
        <ul class="crm-history-list">
          <li v-for="i in history" :key="i.id">
            <button type="button" class="dropdown-item crm-history-row" @click="openTicket(i)">
              <span class="crm-history-code">{{ i.code }}</span>
              <span class="crm-history-title">{{ i.title }}</span>
              <span class="crm-history-status">{{ statusLabel(i.status) }}</span>
            </button>
          </li>
          <li v-if="!history.length" class="ui-empty">{{ t('views.crm.account.noHistory') }}</li>
        </ul>
        <div v-if="totalPages > 1" class="flex gap-2 items-center justify-center mt-3 text-sm text-neutral-600">
          <button type="button" class="btn btn-outline btn-sm" :disabled="page <= 1" @click="loadHistory(page - 1)">‹</button>
          <span>{{ page }} / {{ totalPages }}</span>
          <button type="button" class="btn btn-outline btn-sm" :disabled="page >= totalPages" @click="loadHistory(page + 1)">›</button>
        </div>
      </div>
    </section>
    <section v-else class="crm-account-empty panel">
      <div class="ui-empty">{{ t('views.crm.account.selectPrompt') }}</div>
    </section>

    <CrmTicketFormModal
      v-if="ticketOpen && ticketTarget"
      :issue="ticketTarget"
      :project-id="ticketTarget.projectId"
      @close="ticketOpen = false"
      @saved="onTicketSaved"
    />

    <PiiReasonModal
      v-if="revealOpen"
      :title="t('privacy.revealTitle')"
      :hint="t('privacy.revealHint')"
      :confirm-label="t('privacy.reveal')"
      :busy="revealBusy"
      @close="revealOpen = false"
      @confirm="confirmReveal"
    />
    <PiiReasonModal
      v-if="exportOpen"
      allow-reveal
      :title="t('privacy.exportTitle')"
      :hint="t('privacy.exportHint')"
      :confirm-label="t('views.orgSettings.csvDownload')"
      :busy="exportBusy"
      @close="exportOpen = false"
      @confirm="confirmExport"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useCrmStore } from '@/stores/crmStore'
import { useIssueStore } from '@/stores/issueStore'
import { statusLabelMap, contactPhones } from '@/utils/issue'
import { actionIcon } from '@/utils/uiIcons'
import CrmTicketFormModal from '@/components/CrmTicketFormModal.vue'
import PiiReasonModal from '@/components/PiiReasonModal.vue'
import { downloadCsv } from '@/utils/csv'
import { useDialog } from '@/stores/dialogStore'
import type { Account, Contact, Issue } from '@/types/issue'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'
import { useIssuePermission } from '@/composables/useIssuePermission'
import { useRouter } from 'vue-router'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('account-manage-collapsed')

const { t } = useI18n()
const crmStore = useCrmStore()
const issueStore = useIssueStore()
const dialog = useDialog()

const keyword = ref('')
const creating = ref(false)
const newName = ref('')
const selectedId = ref('')
const selected = ref<Account | null>(null)
const contacts = ref<Contact[]>([])
// phones is the raw comma-separated input string; it's split into an array on save.
const newContact = ref({ name: '', phones: '', email: '' })
const splitPhones = (s: string): string[] => s.split(',').map((p) => p.trim()).filter(Boolean)

// View/edit mode state
const editingAccount = ref(false)
const accBuf = reactive({ name: '', memo: '' })
const editingContactId = ref('')
const contactBuf = reactive({ name: '', phones: '', email: '' })

const history = ref<Issue[]>([])
const page = ref(1)
const totalPages = ref(1)

const ticketOpen = ref(false)
const ticketTarget = ref<Issue | null>(null)

// Personal-data guards. The contact list arrives masked from the server; unmasking it and exporting
// it both need a reason, which the server stores in the audit log.
const contactsMasked = ref(true)
const revealOpen = ref(false)
const revealBusy = ref(false)
const exportOpen = ref(false)
const exportBusy = ref(false)

const filteredAccounts = computed<Account[]>(() => {
  const kw = keyword.value.trim().toLowerCase()
  const all = crmStore.accounts
  return kw ? all.filter((a) => a.name.toLowerCase().includes(kw)) : all
})

function statusLabel(s: string): string { return statusLabelMap[s] || s }

async function selectAccount(id: string) {
  selectedId.value = id
  editingAccount.value = false
  editingContactId.value = ''
  const acc = await crmStore.getAccount(id)
  selected.value = acc
  contacts.value = acc?.contacts || []
  contactsMasked.value = acc?.contactsMasked !== false
  page.value = 1
  await loadHistory(1)
}

async function loadHistory(p: number) {
  if (!selectedId.value) return
  const res = await issueStore.searchIssuesPaged({ accountId: selectedId.value, page: p, pageSize: 20 })
  history.value = res.items as Issue[]
  page.value = res.page || p
  totalPages.value = res.totalPages || 1
}

function startCreate() { creating.value = true; newName.value = '' }
async function createAccount() {
  const name = newName.value.trim()
  if (!name) return
  const acc = await crmStore.createAccount({ name })
  creating.value = false
  newName.value = ''
  await selectAccount(acc.id)
}

// ── Company info: view/edit ──
function startEditAccount() {
  if (!selected.value) return
  accBuf.name = selected.value.name
  accBuf.memo = selected.value.memo || ''
  editingAccount.value = true
}
async function saveAccountEdit() {
  if (!selected.value || !accBuf.name.trim()) return
  const updated = await crmStore.updateAccount(selected.value.id, { name: accBuf.name.trim(), memo: accBuf.memo })
  selected.value = { ...selected.value, name: updated.name, memo: updated.memo }
  editingAccount.value = false
}
async function removeAccount() {
  if (!selected.value) return
  try {
    await crmStore.deleteAccount(selected.value.id)
    selected.value = null
    selectedId.value = ''
    contacts.value = []
    history.value = []
  } catch (e: any) {
    // A 409 means issues still reference it — the client interceptor surfaces the backend message
    console.error('회사 삭제 실패', e?.message || e)
  }
}

// ── Contact ──
// Re-reads the contact list from the server after a write. Going back to the server is what keeps the
// masking honest — writing the raw response straight into the list would unmask whichever row was touched.
async function refreshContacts() {
  if (!selectedId.value) return
  const acc = await crmStore.getAccount(selectedId.value)
  selected.value = acc
  contacts.value = acc?.contacts || []
  contactsMasked.value = acc?.contactsMasked !== false
}

async function addContact() {
  const name = newContact.value.name.trim()
  if (!name || !selectedId.value) return
  await crmStore.createContact(selectedId.value, { name, phones: splitPhones(newContact.value.phones), email: newContact.value.email })
  newContact.value = { name: '', phones: '', email: '' }
  await refreshContacts()
}
// Editing needs the originals — filling the form from the masked row would save the stars back over
// the real name and numbers. A single-record lookup is the detail view, so it needs no reason.
async function startEditContact(c: Contact) {
  editingContactId.value = c.id
  // Blank first: the row switches to the form straight away, and the previous edit's values must not
  // flash in it while the lookup is in flight.
  contactBuf.name = ''
  contactBuf.phones = ''
  contactBuf.email = ''
  const full = c.masked && selectedId.value
    ? await crmStore.getContact(selectedId.value, c.id).catch(() => null)
    : c
  if (!full) { editingContactId.value = ''; return }
  contactBuf.name = full.name
  contactBuf.phones = contactPhones(full).join(', ')
  contactBuf.email = full.email || ''
}
async function saveContactEdit(c: Contact) {
  if (!selectedId.value || !contactBuf.name.trim()) return
  await crmStore.updateContact(selectedId.value, c.id, {
    name: contactBuf.name.trim(), phones: splitPhones(contactBuf.phones), email: contactBuf.email,
  })
  editingContactId.value = ''
  await refreshContacts()
}
async function removeContact(c: Contact) {
  if (!selectedId.value) return
  await crmStore.deleteContact(selectedId.value, c.id)
  contacts.value = contacts.value.filter((x) => x.id !== c.id)
}

// ── Personal data: reveal and export ──
async function confirmReveal({ reason }: { reason: string }) {
  if (!selectedId.value) return
  revealBusy.value = true
  try {
    const acc = await crmStore.getAccount(selectedId.value, { reveal: true, reason })
    selected.value = acc
    contacts.value = acc?.contacts || []
    contactsMasked.value = false
    revealOpen.value = false
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('privacy.revealFailed') })
  } finally {
    revealBusy.value = false
  }
}

// The file is built here but the data comes from the server, which is where the reason and the row
// counts are recorded — a client-only CSV would leave no trace.
async function confirmExport({ reason, reveal }: { reason: string; reveal: boolean }) {
  exportBusy.value = true
  try {
    const res = await crmStore.exportAccounts(reason, reveal)
    const headers = [
      t('views.crm.form.accountName'),
      t('views.crm.account.memo'),
      t('views.crm.account.contactName'),
      t('views.crm.account.phone'),
      t('views.crm.account.email'),
    ]
    const rows: string[][] = []
    for (const a of res.accounts || []) {
      const cs = a.contacts || []
      if (!cs.length) { rows.push([a.name, a.memo || '', '', '', '']); continue }
      for (const c of cs) rows.push([a.name, a.memo || '', c.name, contactPhones(c).join(' / '), c.email || ''])
    }
    const stamp = new Date().toISOString().slice(0, 10)
    downloadCsv(`accounts-${res.revealed ? 'raw' : 'masked'}-${stamp}.csv`, headers, rows)
    exportOpen.value = false
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('privacy.exportFailed') })
  } finally {
    exportBusy.value = false
  }
}

const router = useRouter()
const { canEditIssue } = useIssuePermission()
function openTicket(i: Issue) {
  // No edit rights (IST-72): open the read-only issue page instead of the edit form.
  if (!canEditIssue(i)) { if (i.code) router.push({ name: 'issue-detail', params: { code: i.code } }); return }
  ticketTarget.value = i; ticketOpen.value = true
}
function onTicketSaved() { ticketOpen.value = false; loadHistory(page.value) }

// Refresh the history whenever an issue mutates.
watch(() => issueStore.issueMutationCount, () => { if (selectedId.value) loadHistory(page.value) })

onMounted(async () => {
  await Promise.all([crmStore.loadAccounts(true), crmStore.loadTaxonomies(), issueStore.loadMeta(true)])
})
</script>

<style scoped>
/* Hallmark · pre-emit critique: P4 H5 E4 S5 R5 V4
 * genre: modern-minimal · macrostructure: Workbench · design-system: design.md · designed-as-app
 * contrast: pass (40–41) · tokens: pass (48) · responsive: static pass (49–57)
 */
.crm-accounts-workbench {
  display: flex;
  min-width: 0;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-2);
  overflow-y: auto;
}

.crm-account-rail {
  min-height: 220px;
  max-height: 38dvh;
  flex-shrink: 0;
}

.crm-account-rail-head {
  display: flex;
  flex-shrink: 0;
  gap: var(--space-2);
  padding: var(--space-3);
  border-bottom: 1px solid var(--neutral-100);
}

.crm-account-create {
  flex-shrink: 0;
  padding: var(--space-3);
  border-bottom: 1px solid var(--neutral-100);
  background: var(--neutral-25);
  color: var(--neutral-900);
}

.crm-account-list,
.crm-history-list {
  min-height: 0;
  margin: 0;
  padding: var(--space-1);
  list-style: none;
}

.crm-account-list { flex: 1; overflow-y: auto; }
.crm-account-row { justify-content: space-between; }
.crm-account-row-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.crm-account-row-chevron { flex-shrink: 0; opacity: .45; }
.crm-account-row.selected .crm-account-row-chevron { opacity: 1; }
.crm-account-row:focus-visible,
.crm-history-row:focus-visible {
  outline: 2px solid var(--primary-500);
  outline-offset: -2px;
}
.crm-account-row:active,
.crm-history-row:active { background: var(--neutral-100); }

.crm-account-detail {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--space-4);
  padding-bottom: var(--space-4);
}

.crm-account-card { box-shadow: none; }
/* Marks the contact list as masked, so stars read as policy rather than as missing data. */
.crm-mask-badge {
  margin-left: var(--space-2);
  padding: 1px var(--space-2);
  border-radius: var(--radius-sm);
  background: var(--neutral-100);
  color: var(--neutral-600);
  font-size: var(--text-xs);
  font-weight: 500;
}
.crm-account-name {
  min-width: 0;
  color: var(--neutral-950);
  font-family: var(--font-display);
  font-size: var(--text-xl);
  font-weight: 700;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.crm-account-memo {
  max-width: 68ch;
  margin: var(--space-2) 0 0;
  color: var(--neutral-700);
  font-size: var(--text-sm);
  line-height: 1.6;
  white-space: pre-wrap;
}
.crm-account-memo.is-empty { color: var(--neutral-500); }

.crm-contact-editor,
.crm-contact-add {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.crm-contact-editor { padding: var(--space-1) 0; }
.crm-contact-add {
  margin-top: var(--space-3);
  padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-100);
}
.crm-contact-fields {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-2);
}
.crm-contact-row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-1);
  border-radius: var(--radius-md);
}

.crm-history-list { padding: 0; }
.crm-history-list li + li { border-top: 1px solid var(--neutral-50); }
.crm-history-row {
  display: grid;
  grid-template-columns: minmax(68px, max-content) minmax(0, 1fr) max-content;
  width: 100%;
  border-radius: 0;
}
.crm-history-code {
  color: var(--primary-600);
  font-family: var(--font-mono);
  font-size: var(--text-xs);
  font-weight: 600;
}
.crm-history-title {
  min-width: 0;
  overflow: hidden;
  color: var(--neutral-800);
  text-overflow: ellipsis;
}
.crm-history-status { color: var(--neutral-500); font-size: var(--text-xs); }

.crm-account-empty {
  display: flex;
  min-height: 180px;
  flex: 1;
  align-items: center;
  justify-content: center;
  box-shadow: none;
}

@media (hover: hover) and (pointer: fine) {
  .crm-contact-row:hover { background: var(--neutral-25); }
}

@media (max-width: 36rem) {
  .crm-account-rail-head,
  .crm-contact-fields { align-items: stretch; flex-wrap: wrap; }
  .crm-account-rail-head .field,
  .crm-contact-fields .field { flex-basis: 100%; }
  .crm-contact-row { align-items: flex-start; flex-wrap: wrap; }
  .crm-contact-row > .ml-auto { margin-left: 0; }
  .crm-history-row { grid-template-columns: minmax(0, 1fr) max-content; }
  .crm-history-title { grid-column: 1 / -1; grid-row: 2; }
}

@media (min-width: 48rem) {
  .crm-accounts-workbench {
    display: grid;
    grid-template-columns: minmax(240px, 280px) minmax(0, 1fr);
    gap: var(--space-4);
    overflow: hidden;
  }
  .crm-account-rail { min-height: 0; max-height: none; }
  .crm-account-detail { overflow-y: auto; }
}
</style>
