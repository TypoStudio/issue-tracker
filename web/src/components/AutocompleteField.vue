<template>
  <div class="ac-wrap" ref="rootEl" @click.stop>
    <div class="ac-input-wrap">
      <input
        v-model="query"
        class="field ac-input"
        :placeholder="displayPlaceholder"
        :title="selectionSummary"
        @focus="open = true"
        @input="open = true"
        @keydown="onKeydown"
      />
      <button v-if="hasValue" class="ac-clear" @click="clearAll" :title="t('views.autocompleteField.clear')">&times;</button>
      <svg v-else class="ac-chev-down" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="10" height="10" v-html="actionIcon('chevron-down')"></svg>
    </div>
    <div v-if="open && filtered.length" class="ac-dropdown" ref="dropdownEl">
      <button v-if="!multiple" type="button" class="ac-item ac-item-all" :class="{ selected: !hasValue, highlight: idx === -1 }" @click="choose('')">{{ allLabel }}</button>
      <div v-for="(o, i) in filtered" :key="o.value" class="ac-row" :class="{ selected: isSelected(o.value), highlight: idx === i }">
        <span v-if="multiple" class="ac-check">{{ isSelected(o.value) ? '✓' : '' }}</span>
        <button type="button" class="ac-item pill pill-sm" :class="[o.tone || 'neutral', { selected: isSelected(o.value), highlight: idx === i }]" :style="o.color && !o.tone ? { background: o.color + '22', color: o.color } : {}" @click="choose(o.value, o.label)">
          <UserAvatar v-if="showAvatar" :id="o.value" :name="o.label" :color="o.color || '#8490a5'" :photo-url="o.photoUrl" :team-id="o.teamId" :size="16" :show-team-border="false" />
          <span v-else-if="o.color && !o.tone" class="ac-dot" :style="{ background: o.color }"></span>
          <span class="ac-label">{{ o.label }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
import UserAvatar from '@/components/UserAvatar.vue'
import { actionIcon } from '@/utils/uiIcons'

interface Option { value: string; label: string; color?: string; tone?: string; photoUrl?: string | null; teamId?: string }
type Value = string | string[]
const props = withDefaults(defineProps<{
  modelValue: Value
  options: Option[]
  placeholder?: string
  allLabel?: string
  multiple?: boolean
  showAvatar?: boolean
  allowFreeInput?: boolean
}>(), { placeholder: '', allLabel: '', multiple: false, showAvatar: false, allowFreeInput: false })
const emit = defineEmits<{ 'update:modelValue': [value: Value] }>()

const query = ref('')
const open = ref(false)
const idx = ref(-1)

const selectedArr = computed<string[]>(() => {
  if (props.multiple) return Array.isArray(props.modelValue) ? props.modelValue as string[] : []
  const v = props.modelValue as string
  return v ? [v] : []
})
const hasValue = computed(() => selectedArr.value.length > 0)
const selectedSet = computed(() => new Set(selectedArr.value))
const isSelected = (v: string) => selectedSet.value.has(v)
const selectedOptions = computed(() => selectedArr.value.map(v => props.options.find(o => o.value === v) || { value: v, label: v }))
const selectionSummary = computed(() => selectedOptions.value.map(o => o.label).join(', '))
const displayPlaceholder = computed(() => {
  if (props.multiple && selectedArr.value.length) {
    return selectedArr.value.length === 1 ? selectedOptions.value[0]!.label : `${props.placeholder} · ${selectedArr.value.length}`
  }
  return props.placeholder
})

// sync query with label when external value changes in single mode
watch(() => props.modelValue, () => {
  if (props.multiple) return
  const v = props.modelValue as string
  const found = props.options.find(o => o.value === v)
  query.value = found ? found.label : ''
}, { immediate: true })

const filtered = computed(() => {
  const q = query.value.toLowerCase().trim()
  // in single mode, show all if query matches the selected value
  if (!props.multiple) {
    const selectedLabel = props.options.find(o => o.value === props.modelValue)?.label.toLowerCase()
    if (!q || q === selectedLabel) return props.options
  }
  if (!q) return props.options
  return props.options.filter(o => o.label.toLowerCase().includes(q))
})

const choose = (v: string, label?: string) => {
  if (props.multiple) {
    const cur = selectedArr.value
    const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v]
    emit('update:modelValue', next)
    query.value = ''
    idx.value = -1
    return
  }
  emit('update:modelValue', v)
  query.value = v ? (label ?? '') : ''
  open.value = false
  idx.value = -1
}

const removeValue = (v: string) => {
  if (!props.multiple) return
  emit('update:modelValue', selectedArr.value.filter(x => x !== v))
}

const clearAll = () => {
  if (props.multiple) emit('update:modelValue', [])
  else emit('update:modelValue', '')
  query.value = ''
  open.value = false
  idx.value = -1
}

const onKeydown = (e: KeyboardEvent) => {
  // remove last chip on Backspace (multi mode, query is empty)
  if (props.multiple && e.key === 'Backspace' && !query.value && selectedArr.value.length) {
    const last = selectedArr.value[selectedArr.value.length - 1]
    if (last !== undefined) removeValue(last)
    return
  }
  if (!open.value) return
  const list = filtered.value
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    idx.value = Math.min(idx.value + 1, list.length - 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    idx.value = Math.max(idx.value - 1, -1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    if (idx.value === -1) {
      if (props.allowFreeInput && query.value.trim()) {
        const v = query.value.trim()
        if (props.multiple) {
          if (!selectedArr.value.includes(v)) emit('update:modelValue', [...selectedArr.value, v])
          query.value = ''
        } else {
          emit('update:modelValue', v)
          query.value = ''
          open.value = false
        }
      } else if (!props.multiple) choose('')
    } else if (list[idx.value]) {
      choose(list[idx.value]!.value, list[idx.value]!.label)
    }
  } else if (e.key === 'Escape') {
    open.value = false
    idx.value = -1
  }
}
watch(query, () => { idx.value = -1 })

const rootEl = ref<HTMLElement | null>(null)
const closeOnOutside = () => { open.value = false; idx.value = -1 }
const onFocusIn = (e: FocusEvent) => {
  // close when focus moves to another input/focusable element
  const target = e.target as HTMLElement | null
  if (!target) return
  if (rootEl.value && rootEl.value.contains(target)) return
  open.value = false
  idx.value = -1
}
onMounted(() => {
  document.addEventListener('click', closeOnOutside)
  document.addEventListener('focusin', onFocusIn)
})
onUnmounted(() => {
  document.removeEventListener('click', closeOnOutside)
  document.removeEventListener('focusin', onFocusIn)
})
</script>

<style scoped lang="scss">
.ac-wrap { position: relative; display: inline-flex; align-items: center; width: 100px; }
.ac-input-wrap { position: relative; width: 100%; display: flex; align-items: center; height: 32px; padding: 0; border: 0; border-radius: var(--radius-md); background: transparent; }
.ac-input { width: 100%; height: 32px; padding: 0 22px 0 8px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0); outline: none; font: inherit; font-size: var(--text-xs); color: var(--neutral-800); text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.ac-input:focus { border-color: var(--primary-400); box-shadow: 0 0 0 2px var(--primary-50); }
.ac-input::placeholder { color: var(--neutral-500); }
.ac-clear { position: absolute; right: 4px; top: 50%; transform: translateY(-50%); width: 16px; height: 16px; border: none; background: var(--neutral-200); color: var(--neutral-500); border-radius: 50%; font-size: var(--text-xs); cursor: pointer; display: flex; align-items: center; justify-content: center; line-height: 1; }
.ac-clear:hover { background: var(--neutral-300); }
.ac-chev-down { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); color: var(--neutral-400); pointer-events: none; }
.ac-dropdown { position: absolute; top: 100%; left: 0; margin-top: 4px; min-width: 100%; width: max-content; max-width: 320px; max-height: 240px; overflow-y: auto; background: var(--neutral-0); border: 1px solid var(--neutral-100); border-radius: var(--radius-lg); box-shadow: var(--shadow-xl); padding: 6px; z-index: 100; display: flex; flex-direction: column; align-items: stretch; gap: 4px; box-sizing: border-box; }
.ac-row { display: flex; align-items: center; gap: 4px; width: 100%; }
.ac-row.highlight, .ac-row.selected { /* style applied to inner pill */ }
.ac-check { display: inline-flex; width: 12px; justify-content: center; font-size: var(--text-xs); font-weight: 700; color: var(--primary-500); flex-shrink: 0; }
/* identical to issue list .pill pill-sm. color/size reuse the global .pill rule in main.css */
.ac-item:hover, .ac-item.highlight { filter: brightness(0.96); }
.ac-item.selected { box-shadow: 0 0 0 2px var(--primary-200); font-weight: 600; }
.ac-item-all { background: none !important; color: var(--neutral-600); align-self: flex-start; }
.ac-check { width: 10px; font-size: var(--text-xxs); font-weight: 700; text-align: center; }
.ac-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 160px; }
.ac-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
.ac-avatar { width: 16px; height: 16px; border-radius: 50%; display: flex; align-items: center; justify-content: center; font-size: var(--text-xxxs); font-weight: 600; color: #fff; flex-shrink: 0; }
</style>
