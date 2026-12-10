<template>
  <!-- Status management, shared by the regular and CRM sets. CRM mode adds the crm_ prefix automatically and strips it for display. -->
  <section class="card" :class="{ 'sec-collapsed': isSecCollapsed(mode) }">
    <div class="card-head sec-head">
      <h2 class="card-title sec-toggle" @click="toggleSec(mode)">
        <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('circle-dot')"></svg>
        {{ title }}
        <span class="card-count">{{ visibleStatuses.length }}</span>
        <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg>
      </h2>
      <button v-if="authStore.isMaster && !visibleStatuses.length" type="button" class="btn-seed-default" :disabled="seeding" @click="seed">
        <span v-if="seeding" class="btn-spin"></span>{{ t('views.settings.addDefaults') }}
      </button>
    </div>
    <div class="item-list">
      <div v-if="!visibleStatuses.length" class="ui-empty">{{ t('views.settings.noStatuses') }}</div>
      <div
        v-for="(s, idx) in visibleStatuses"
        :key="s + '-' + renderKey"
        class="item-row status-row"
        :class="{ dragging: dragIdx === idx, 'drag-over': dropIdx === idx }"
        :draggable="authStore.isMaster"
        @dragstart="authStore.isMaster && onDragStart(idx, $event)"
        @dragover.prevent="authStore.isMaster && onDragOver(idx)"
        @dragleave="authStore.isMaster && onDragLeave(idx)"
        @drop.prevent="authStore.isMaster && onDrop(idx)"
        @dragend="authStore.isMaster && onDragEnd()"
      >
        <template v-if="authStore.isMaster && editing === s">
          <input v-model="editColor" type="color" class="field-color" />
          <input v-model="editLabel" class="field field-sm" :placeholder="t('views.settings.displayNamePlaceholder')" />
          <ComboSelect v-model="editCategory" class="combo-category" :options="categoryOptions" />
          <input v-model="editKey" class="field field-sm" :placeholder="keyPlaceholderText" style="max-width:210px" />
          <button class="btn-action save" :disabled="savingKey === s" @click="save(s)">
            <span v-if="savingKey === s" class="btn-spin"></span>
            <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
            {{ t('common.save') }}
          </button>
          <button class="btn-action" @click="editing = null">{{ t('common.cancel') }}</button>
        </template>
        <template v-else>
          <span v-if="authStore.isMaster" class="drag-handle" :title="t('views.settings.dragToReorder')">
            <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
              <circle cx="3" cy="2" r="1.2"/><circle cx="7" cy="2" r="1.2"/>
              <circle cx="3" cy="7" r="1.2"/><circle cx="7" cy="7" r="1.2"/>
              <circle cx="3" cy="12" r="1.2"/><circle cx="7" cy="12" r="1.2"/>
            </svg>
          </span>
          <span class="status-dot" :style="{ background: statusHexMap[s] || '#8490a5' }"></span>
          <span class="status-label">{{ statusLabelMap[s] || displayKey(s) }}</span>
          <span v-if="statusCategoryMap[s]" class="status-category" :class="'cat-' + categoryClass(statusCategoryMap[s])">
            <svg class="status-cat-icon" viewBox="0 0 24 24" v-html="statusCatIcon(s)"></svg>
            {{ categoryLabel(statusCategoryMap[s]) }}
          </span>
          <code class="status-code">{{ displayKey(s) }}</code>
          <div v-if="authStore.isMaster" class="row-actions">
            <button class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEdit(s)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
            </button>
            <button class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" :disabled="deletingKey === s" @click="remove(s)">
              <span v-if="deletingKey === s" class="btn-spin"></span>
              <svg v-else fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
            </button>
          </div>
        </template>
      </div>
    </div>
    <form v-if="authStore.isMaster" class="add-form" :class="{ 'no-sep': !visibleStatuses.length }" @submit.prevent="add">
      <input v-model="newColor" type="color" class="field-color" @input="newColorTouched = true" />
      <input v-model="newLabel" :placeholder="t('views.settings.displayNamePlaceholder')" required class="field" @input="onLabelInput" />
      <ComboSelect v-model="newCategory" class="combo-category" :options="categoryOptions" />
      <input v-model="newKey" :placeholder="keyPlaceholderText" required class="field" style="max-width:210px" />
      <button type="submit" class="btn btn-primary" :disabled="addBusy">
        <span v-if="addBusy" class="btn-spin"></span>{{ t('common.add') }}
      </button>
    </form>
  </section>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
import { statusLabelMap, statusHexMap, statusCategoryMap, statusCategories, statusCatIcon } from '@/utils/issue'
import { colorFromSeed } from '@/utils/avatarColor'
import { themePrimaryHex } from '@/utils/themeColor'
import { useIssueStore } from '@/stores/issueStore'
import { useCrmStore } from '@/stores/crmStore'
import { useAuthStore } from '@/stores/authStore'
import { useDialog } from '@/stores/dialogStore'
import ComboSelect from '@/components/ComboSelect.vue'
import type { IssueStatus } from '@/types/issue'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

const props = defineProps<{ mode: 'default' | 'crm'; title: string; keyPlaceholder?: string }>()

// Folds like the sections around it. The mode keys it, so the regular and CRM sets fold separately.
const { isSecCollapsed, toggleSec } = useCollapsibleSections('status-manager-collapsed')

const { t } = useI18n()
const issueStore = useIssueStore()
const crmStore = useCrmStore()
const authStore = useAuthStore()
const dialog = useDialog()

const CRM_PREFIX = 'crm_'
const isCrm = computed(() => props.mode === 'crm')

// The display key (crm_ removed) and the internal key (crm_ added automatically, without doubling the prefix)
const displayKey = (k: string) => (isCrm.value && k.startsWith(CRM_PREFIX) ? k.slice(CRM_PREFIX.length) : k)
const toInternal = (k: string) => {
  const clean = k.trim().replace(/^crm_/, '')
  return isCrm.value ? CRM_PREFIX + clean : clean
}
const isMine = (k: string) => (isCrm.value ? k.startsWith(CRM_PREFIX) : !k.startsWith(CRM_PREFIX))

const visibleStatuses = computed(() => issueStore.statusOptions.filter(isMine))
const keyPlaceholderText = computed(() => props.keyPlaceholder || t('views.settings.snakeCasePlaceholder'))

const renderKey = ref(0)
const forceUpdate = () => { renderKey.value++ }

const categoryLabel = (cat: string) => cat === 'todo' ? t('category.todo') : cat === 'doing' ? t('category.doing') : cat === 'done' ? t('category.done') : t('category.other')
const categoryClass = (cat: string) => cat === 'todo' ? 'todo' : cat === 'doing' ? 'doing' : cat === 'done' ? 'done' : 'other'
const categoryToneMap: Record<string, string> = { todo: 'neutral', doing: 'primary', done: 'success' }
const categoryOptions = computed(() => [{ value: '', label: t('views.settings.categoryPlaceholder') }, ...statusCategories.map((c) => ({ value: c, label: categoryLabel(c), chipTone: categoryToneMap[c] || 'neutral' }))])

// ── add ──
const newKey = ref('')
const newLabel = ref('')
const newColor = ref(themePrimaryHex())
const newColorTouched = ref(false)
const newCategory = ref('')
const addBusy = ref(false)
const onLabelInput = () => {
  if (newColorTouched.value) return
  newColor.value = newLabel.value ? colorFromSeed(newLabel.value) : themePrimaryHex()
}
const add = async () => {
  if (!newKey.value.trim() || !newLabel.value || addBusy.value) return
  addBusy.value = true
  try {
    await issueStore.addStatus(toInternal(newKey.value) as IssueStatus, newLabel.value, newColor.value, newCategory.value)
    newKey.value = ''; newLabel.value = ''; newColor.value = themePrimaryHex(); newCategory.value = ''; newColorTouched.value = false
    forceUpdate()
  } finally { addBusy.value = false }
}

// ── edit ──
const editing = ref<string | null>(null)
const editKey = ref('')
const editLabel = ref('')
const editColor = ref('')
const editCategory = ref('')
const savingKey = ref<string | null>(null)
const deletingKey = ref<string | null>(null)
const startEdit = (key: string) => { editing.value = key; editKey.value = displayKey(key); editLabel.value = statusLabelMap[key] || displayKey(key); editColor.value = statusHexMap[key] || '#8490a5'; editCategory.value = statusCategoryMap[key] || '' }
const save = async (oldKey: string) => {
  const newInternal = toInternal(editKey.value), label = editLabel.value.trim()
  if (!editKey.value.trim() || !label || savingKey.value) return
  savingKey.value = oldKey
  try {
    if (newInternal !== oldKey) {
      await issueStore.addStatus(newInternal as IssueStatus, label, editColor.value, editCategory.value)
      for (const issue of issueStore.issues) { if (issue.status === oldKey) await issueStore.updateIssue(issue.id, { status: newInternal as IssueStatus }) }
      await issueStore.removeStatus(oldKey as IssueStatus)
    } else {
      await issueStore.addStatus(oldKey as IssueStatus, label, editColor.value, editCategory.value)
    }
    editing.value = null; forceUpdate()
  } finally { savingKey.value = null }
}
const remove = async (key: string) => {
  if (deletingKey.value) return
  if (!(await dialog.confirm({ message: t('views.settings.deleteConfirm'), danger: true }))) return
  deletingKey.value = key
  try { await issueStore.removeStatus(key as IssueStatus); forceUpdate() }
  finally { deletingKey.value = null }
}

// ── seed defaults ──
const seeding = ref(false)
const seed = async () => {
  if (seeding.value) return
  seeding.value = true
  try {
    if (isCrm.value) { await crmStore.seedCrmDefaults(); await issueStore.loadMeta(true) }
    else await issueStore.addDefaultStatuses()
    forceUpdate()
  } finally { seeding.value = false }
}

// ── drag reorder (reorders within the displayed subset only, then merges into the full order) ──
const dragIdx = ref<number | null>(null)
const dropIdx = ref<number | null>(null)
const onDragStart = (idx: number, e: DragEvent) => {
  dragIdx.value = idx
  if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(idx)) }
}
const onDragOver = (idx: number) => { dropIdx.value = idx }
const onDragLeave = (idx: number) => { if (dropIdx.value === idx) dropIdx.value = null }
const onDrop = async (toIdx: number) => {
  const fromIdx = dragIdx.value
  if (fromIdx === null || fromIdx === toIdx) { dragIdx.value = null; dropIdx.value = null; return }
  const visible = [...visibleStatuses.value]
  const [moved] = visible.splice(fromIdx, 1)
  visible.splice(toIdx, 0, moved!)
  // Slot the reordered sequence back into the positions this group occupied in the full list, leaving other groups where they were.
  const full = [...issueStore.statusOptions]
  let vi = 0
  for (let i = 0; i < full.length; i++) { if (isMine(full[i]!)) full[i] = visible[vi++]! }
  issueStore.statusOptions = full as IssueStatus[]
  dragIdx.value = null; dropIdx.value = null
  forceUpdate()
  await issueStore.saveStatusOrder(full.map((key, i) => ({ key, order: i })))
}
const onDragEnd = () => { dragIdx.value = null; dropIdx.value = null }
</script>

<style scoped>
.item-list { display: flex; flex-direction: column; gap: 4px; margin-bottom: var(--space-4); }
.item-row {
  display: flex; align-items: center; gap: var(--space-2);
  padding: var(--space-2) var(--space-1); border-radius: var(--radius-md);
  transition: background .1s, box-shadow .15s, opacity .15s; min-height: 40px;
}
.item-row:hover { background: var(--neutral-25); }
.status-row { cursor: grab; border: 2px solid transparent; }
.status-row:active { cursor: grabbing; }
.status-row.dragging { opacity: .4; }
.status-row.drag-over { border-color: var(--primary-400); background: var(--primary-50); }
.drag-handle {
  display: flex; align-items: center; justify-content: center; width: 16px;
  color: var(--neutral-300); flex-shrink: 0; cursor: grab; transition: color .1s;
}
.drag-handle:active { cursor: grabbing; }
.status-row:hover .drag-handle { color: var(--neutral-500); }
.status-dot { width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0; }
.status-cat-icon { width: 11px; height: 11px; flex-shrink: 0; vertical-align: middle; margin-right: 3px; }
.status-category {
  display: inline-flex; align-items: center; font-size: var(--text-xxs); font-weight: 600;
  color: var(--neutral-500); background: var(--neutral-50); padding: 2px 8px; border-radius: var(--radius-full);
}
.status-category.cat-todo { color: var(--neutral-700); background: var(--neutral-100); }
.status-category.cat-doing { color: var(--primary-600); background: var(--primary-50); }
.status-category.cat-done { color: var(--success-dark); background: var(--success-light); }
.status-label { font-size: var(--text-sm); color: var(--neutral-900); font-weight: 500; flex: 1; }
.status-code {
  font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500);
  background: var(--neutral-50); padding: 2px 6px; border-radius: var(--radius-sm);
}
.combo-category { width: 140px; }
.row-actions { display: flex; gap: var(--space-1); flex-shrink: 0; }
.add-form {
  display: flex; gap: var(--space-2); align-items: center;
  padding-top: var(--space-3); border-top: 1px solid var(--neutral-50);
}
/* Nothing above it to separate — see CrmTaxonomyItems. */
.add-form.no-sep { border-top: none; padding-top: 0; }
.field { flex: 1; min-width: 0; }
.field-sm { flex: 1; }
.btn-seed-default {
  flex-shrink: 0; display: inline-flex; align-items: center; gap: 6px;
  padding: 4px 10px; font-size: var(--text-xs);
  border: 1px solid var(--neutral-300); border-radius: 6px;
  background: transparent; color: var(--neutral-700); cursor: pointer;
}
.btn-seed-default:hover { background: var(--neutral-100); }
.btn-seed-default:disabled { opacity: 0.6; cursor: default; }
</style>
