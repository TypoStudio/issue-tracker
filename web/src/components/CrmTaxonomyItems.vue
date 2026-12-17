<template>
  <!-- Taxonomy item list (recursive) — edit, drag, add, delete, plus expanding the hierarchy (mid and minor levels). A node can hold children while depth < maxDepth-1. -->
  <div class="item-list">
    <div v-if="!items.length" class="ui-empty">{{ t('views.crm.taxonomy.noItems') }}</div>
    <template v-for="(item, idx) in items" :key="item.key">
      <div
        class="item-row tax-row"
        :class="{ dragging: dragIdx === idx, 'drag-over': dropIdx === idx }"
        :draggable="editKey !== item.key"
        @dragstart="onDragStart(idx, $event)"
        @dragover.prevent="onDragOver(idx)"
        @dragleave="onDragLeave(idx)"
        @drop.prevent="onDrop(idx)"
        @dragend="onDragEnd"
      >
        <!-- Edit mode (label, then key) -->
        <template v-if="editKey === item.key">
          <input v-model="editBuf.color" type="color" class="field-color" :title="t('views.crm.taxonomy.color')" @input="editColorTouched = true" />
          <input v-model="editBuf.label" class="field field-sm flex-1 min-w-0" :placeholder="t('views.crm.taxonomy.itemLabel')" @input="onEditLabelInput(item)" @keyup.enter="saveEdit(item)" />
          <input v-model="editBuf.key" class="field field-sm w-36" :placeholder="t('views.crm.taxonomy.itemKey')" @keyup.enter="saveEdit(item)" />
          <label v-if="withFlags && taxKey === 'reception_type'" class="flag-toggle"><input type="checkbox" v-model="editBuf.isFault" /> {{ t('views.crm.taxonomy.isFault') }}</label>
          <label v-else-if="withFlags && taxKey === 'resolution_method'" class="flag-toggle"><input type="checkbox" v-model="editBuf.isTransfer" /> {{ t('views.crm.taxonomy.isTransfer') }}</label>
          <!-- SLA targets in minutes (IST-10). They hang off the reception type, so only that taxonomy shows them. Empty means no target. -->
          <template v-if="withFlags && taxKey === 'reception_type'">
            <input v-model="editBuf.slaFirstResponseMin" type="number" min="0" class="field field-sm w-20" :placeholder="t('views.crm.sla.firstResponse')" :title="t('views.crm.sla.firstResponseMin')" @keyup.enter="saveEdit(item)" />
            <input v-model="editBuf.slaResolveMin" type="number" min="0" class="field field-sm w-20" :placeholder="t('views.crm.sla.resolve')" :title="t('views.crm.sla.resolveMin')" @keyup.enter="saveEdit(item)" />
          </template>
          <span class="ml-auto"></span>
          <button type="button" class="btn-action save" @click="saveEdit(item)">
            <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="12" height="12" v-html="actionIcon('save')"></svg>
            {{ t('common.save') }}
          </button>
          <button type="button" class="btn-action" @click="editKey = ''">{{ t('common.cancel') }}</button>
        </template>

        <!-- View mode (reorder handle, then expander, then label) -->
        <template v-else>
          <span class="drag-handle" :title="t('views.settings.dragToReorder')">
            <svg width="12" height="16" viewBox="0 0 10 14" fill="currentColor">
              <circle cx="3" cy="2" r="1.3"/><circle cx="7" cy="2" r="1.3"/>
              <circle cx="3" cy="7" r="1.3"/><circle cx="7" cy="7" r="1.3"/>
              <circle cx="3" cy="12" r="1.3"/><circle cx="7" cy="12" r="1.3"/>
            </svg>
          </span>
          <button v-if="canNest" type="button" class="expand-btn" :class="{ open: expanded.has(item.key) }" :aria-label="t('common.expand')" @click="toggle(item.key)">
            <svg fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('chevron-right')"></svg>
          </button>
          <span class="tax-dot" :style="{ background: item.color || 'var(--neutral-300)' }"></span>
          <span class="tax-label">{{ label(item.label) }}</span>
          <span v-if="item.isFault" class="flag-badge">{{ t('views.crm.taxonomy.isFault') }}</span>
          <span v-if="item.isTransfer" class="flag-badge">{{ t('views.crm.taxonomy.isTransfer') }}</span>
          <span v-if="slaText(item)" class="sla-badge">{{ slaText(item) }}</span>
          <span v-if="canNest && item.children && item.children.length" class="child-count">{{ item.children.length }}</span>
          <code class="tax-key">{{ item.key }}</code>
          <div class="row-actions">
            <button type="button" class="btn-action icon-only" :title="t('common.edit')" :aria-label="t('common.edit')" @click="startEdit(item)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('edit')"></svg>
            </button>
            <button type="button" class="btn-action danger icon-only" :title="t('common.delete')" :aria-label="t('common.delete')" @click="removeItem(idx)">
              <svg fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('trash')"></svg>
            </button>
          </div>
        </template>
      </div>

      <!-- Children (mid and minor levels) — recursive -->
      <div v-if="canNest && expanded.has(item.key)" class="nested">
        <CrmTaxonomyItems
          :items="ensureChildren(item)"
          :depth="depth + 1"
          :max-depth="maxDepth"
          :tax-key="taxKey"
          @change="emit('change')"
        />
      </div>
    </template>

    <!-- Add an item (full size, matching the add forms on other pages) -->
    <form class="add-form" :class="{ 'no-sep': !items.length }" @submit.prevent="addItem">
      <input v-model="draft.color" type="color" class="field-color" :title="t('views.crm.taxonomy.color')" @input="draftColorTouched = true" />
      <input v-model="draft.label" class="field flex-1 min-w-0" :placeholder="t('views.crm.taxonomy.itemLabel')" @input="onDraftLabelInput" />
      <input v-model="draft.key" class="field w-36" :placeholder="t('views.crm.taxonomy.itemKey')" />
      <button type="submit" class="btn btn-primary flex-shrink-0" :disabled="!validKey(draft.key)">{{ t('common.add') }}</button>
    </form>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { actionIcon } from '@/utils/uiIcons'
import { colorFromSeed } from '@/utils/avatarColor'
import { formatMinutes } from '@/utils/crmSla'
import { useDialog } from '@/stores/dialogStore'
import type { TaxonomyNode } from '@/types/issue'

const props = defineProps<{ items: TaxonomyNode[]; depth: number; maxDepth: number; taxKey: string }>()
const emit = defineEmits<{ change: [] }>()

const { t, locale } = useI18n()
const dialog = useDialog()

const canNest = computed(() => props.depth < props.maxDepth - 1)
const withFlags = computed(() => props.depth === 0)

const editKey = ref('')
// The SLA targets start as '' (no target) but v-model on a number input replaces that with a
// number as soon as the field is typed in — and with '' again when it is cleared, so the buffer
// holds either.
const editBuf = reactive<{ key: string; label: string; color: string; isFault: boolean; isTransfer: boolean; slaFirstResponseMin: string | number; slaResolveMin: string | number }>(
  { key: '', label: '', color: '#8490a5', isFault: false, isTransfer: false, slaFirstResponseMin: '', slaResolveMin: '' })
const editColorTouched = ref(false)
const draft = reactive({ key: '', label: '', color: '#8490a5' })
const draftColorTouched = ref(false)
const expanded = reactive(new Set<string>())

// The color follows the label/key input automatically, unless a color was picked by hand — then it stays.
function onDraftLabelInput() {
  if (draftColorTouched.value) return
  const seed = draft.label || draft.key
  if (seed) draft.color = colorFromSeed(seed)
}
function onEditLabelInput(item: TaxonomyNode) {
  if (editColorTouched.value) return
  const seed = editBuf.label || label(item.label) || item.key
  if (seed) editBuf.color = colorFromSeed(seed)
}

const dragIdx = ref(-1)
const dropIdx = ref(-1)

const label = (l: TaxonomyNode['label']): string =>
  typeof l === 'string' ? l : (l?.[locale.value as 'ko' | 'en' | 'ja'] || (locale.value === 'ko' ? l?.ko || l?.en : l?.en || l?.ko) || '')

const ITEM_KEY_RE = /^[a-z][a-z0-9_]{1,32}$/
function validKey(k: string): boolean { return ITEM_KEY_RE.test((k || '').trim()) }

function toggle(key: string) { expanded.has(key) ? expanded.delete(key) : expanded.add(key) }
function ensureChildren(item: TaxonomyNode): TaxonomyNode[] {
  if (!item.children) item.children = []
  return item.children
}

function startEdit(item: TaxonomyNode) {
  editBuf.key = item.key
  editBuf.label = label(item.label)
  editBuf.color = item.color || colorFromSeed(label(item.label) || item.key)
  // Changing the label also changes the color; picking a color by hand during this edit pins it from then on.
  editColorTouched.value = false
  editBuf.isFault = !!item.isFault
  editBuf.isTransfer = !!item.isTransfer
  editBuf.slaFirstResponseMin = item.slaFirstResponseMin || ''
  editBuf.slaResolveMin = item.slaResolveMin || ''
  editKey.value = item.key
}

// "" / 0 / anything unparseable clears the target; the server treats a missing value as "no SLA".
function minutesOrUndefined(v: string | number): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
}
// View-mode summary of the configured targets, e.g. "30m / 4h".
function slaText(item: TaxonomyNode): string {
  if (!item.slaFirstResponseMin && !item.slaResolveMin) return ''
  const part = (m?: number) => (m ? formatMinutes(m) : '—')
  return `${part(item.slaFirstResponseMin)} / ${part(item.slaResolveMin)}`
}
async function saveEdit(item: TaxonomyNode) {
  const newKey = editBuf.key.trim()
  if (newKey !== item.key) {
    // Key change: validated for format and duplicates. Existing CRM tickets reference the key, so changing it can desync historical data.
    if (!validKey(newKey)) {
      await dialog.alert({ message: t('views.crm.taxonomy.invalidKey') })
      return
    }
    if (props.items.some((i) => i !== item && i.key === newKey)) {
      await dialog.alert({ message: t('views.crm.taxonomy.duplicateKey') })
      return
    }
    item.key = newKey
  }
  item.label = editBuf.label.trim() || item.key
  item.color = editBuf.color || undefined
  if (withFlags.value && props.taxKey === 'reception_type') {
    item.isFault = editBuf.isFault || undefined
    item.slaFirstResponseMin = minutesOrUndefined(editBuf.slaFirstResponseMin)
    item.slaResolveMin = minutesOrUndefined(editBuf.slaResolveMin)
  }
  if (withFlags.value && props.taxKey === 'resolution_method') item.isTransfer = editBuf.isTransfer || undefined
  editKey.value = ''
  emit('change')
}

function addItem() {
  const key = draft.key.trim()
  if (!validKey(key)) return
  if (props.items.some((i) => i.key === key)) return
  props.items.push({ key, label: draft.label.trim() || key, ...(draft.color ? { color: draft.color } : {}) })
  draft.key = ''
  draft.label = ''
  draft.color = '#8490a5'
  draftColorTouched.value = false
  emit('change')
}
async function removeItem(idx: number) {
  if (!(await dialog.confirm({ message: t('views.crm.taxonomy.deleteConfirm'), danger: true }))) return
  props.items.splice(idx, 1)
  emit('change')
}

// Drag reordering (within this list)
function onDragStart(idx: number, e: DragEvent) {
  dragIdx.value = idx
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}
function onDragOver(idx: number) { dropIdx.value = idx }
function onDragLeave(idx: number) { if (dropIdx.value === idx) dropIdx.value = -1 }
function onDrop(idx: number) {
  const from = dragIdx.value
  if (from >= 0 && from !== idx) {
    const [moved] = props.items.splice(from, 1)
    if (moved) { props.items.splice(idx, 0, moved); emit('change') }
  }
  onDragEnd()
}
function onDragEnd() { dragIdx.value = -1; dropIdx.value = -1 }
</script>

<style scoped>
.item-list { display: flex; flex-direction: column; gap: 4px; }
.item-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-1);
  border-radius: var(--radius-md);
  min-height: 40px;
  border: 2px solid transparent;
  transition: background 0.1s, opacity 0.15s, border-color 0.15s;
}
.item-row:hover { background: var(--neutral-25); }
.tax-row { cursor: grab; }
.tax-row:active { cursor: grabbing; }
.tax-row.dragging { opacity: 0.4; }
.tax-row.drag-over { border-color: var(--primary-400); background: var(--primary-50); }

.expand-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 24px; height: 24px; flex-shrink: 0;
  border: none; background: transparent; color: var(--neutral-600); cursor: pointer;
  border-radius: var(--radius-sm); transition: transform 0.15s, color 0.1s, background 0.1s;
}
.expand-btn:hover { color: var(--neutral-900); background: var(--neutral-100); }
.expand-btn.open { transform: rotate(90deg); }

.drag-handle {
  display: flex; align-items: center; justify-content: center;
  width: 16px; color: var(--neutral-300); flex-shrink: 0; cursor: grab; transition: color 0.1s;
}
.tax-row:hover .drag-handle { color: var(--neutral-500); }

.tax-dot { width: 12px; height: 12px; border-radius: 50%; flex-shrink: 0; }
.tax-label { flex: 1; min-width: 0; font-size: var(--text-sm); font-weight: 500; color: var(--neutral-900); }
.tax-key {
  font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-400);
  background: var(--neutral-50); padding: 2px 6px; border-radius: var(--radius-sm); flex-shrink: 0;
}

.child-count {
  font-family: var(--font-mono); font-size: var(--text-xxs); color: var(--neutral-500);
  background: var(--neutral-100); padding: 0 6px; border-radius: var(--radius-full);
}
.flag-badge {
  font-size: var(--text-xxs); font-weight: 600; color: var(--warning-dark);
  background: var(--warning-light); padding: 1px 7px; border-radius: var(--radius-full);
}
/* Configured SLA targets, shown as "첫 응답 / 처리" */
.sla-badge {
  font-family: var(--font-mono); font-size: var(--text-xxs); color: var(--neutral-600);
  background: var(--neutral-100); padding: 1px 7px; border-radius: var(--radius-full);
}
.flag-toggle {
  display: inline-flex; align-items: center; gap: 4px;
  font-size: var(--text-xs); color: var(--neutral-600); white-space: nowrap; flex-shrink: 0;
}
.row-actions { display: flex; gap: var(--space-1); flex-shrink: 0; }

.nested {
  margin: 2px 0 6px 26px;
  padding-left: var(--space-3);
  border-left: 1px solid var(--neutral-200);
}

.add-form {
  display: flex; align-items: center; gap: var(--space-2);
  margin-top: var(--space-2); padding-top: var(--space-3);
  border-top: 1px solid var(--neutral-50);
}
/* Nothing above it to separate — an empty list would otherwise show a line under its own
   "no items" message. */
.add-form.no-sep { border-top: none; padding-top: 0; }
</style>
