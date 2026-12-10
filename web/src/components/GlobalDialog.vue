<template>
  <transition name="gd-fade">
    <div v-if="top" class="fixed inset-0 flex items-center justify-center z-[2000] bg-black/40" @click.self="onCancel">
      <div class="gd-modal bg-neutral-0 rounded-xl shadow-xl w-[420px] max-w-[90vw] flex flex-col overflow-hidden">
        <header class="pt-3 px-4" v-drag-handle>
          <h3 class="m-0 text-md font-bold text-neutral-950" style="font-family: 'Outfit', 'Pretendard', sans-serif">{{ top.title || defaultTitle }}</h3>
        </header>
        <div class="py-3 px-4 text-sm leading-[1.6] text-neutral-800 whitespace-pre-wrap [word-break:break-word]">{{ top.message }}</div>
        <div v-if="top.type === 'select'" class="px-4 pb-3 flex flex-col gap-1 max-h-[45vh] overflow-y-auto">
          <button
            v-for="opt in (top.options || [])"
            :key="opt.value"
            type="button"
            class="gd-option flex items-center gap-2 w-full px-3 py-2 text-sm text-left text-neutral-800 bg-transparent border border-solid border-neutral-200 rounded-md cursor-pointer hover:bg-neutral-50 hover:border-primary-300"
            @click="store.answer(opt.value)"
          >
            <span class="w-2 h-2 rounded-full shrink-0" :style="{ background: opt.color || 'var(--neutral-400)' }"></span>
            {{ opt.label }}
          </button>
        </div>
        <div v-if="top.type === 'prompt'" class="px-4 pb-3">
          <input
            ref="inputEl"
            v-model="inputVal"
            class="w-full box-border h-[34px] px-3 text-sm text-neutral-900 bg-neutral-0 border border-solid border-neutral-200 rounded-md outline-none transition-[border-color,box-shadow] duration-150 focus:border-primary-400 focus:shadow-[0_0_0_3px_var(--primary-50)] placeholder:text-neutral-400"
            type="text"
            autocomplete="off"
            spellcheck="false"
            :placeholder="top.placeholder || ''"
            @keydown.enter.prevent="onEnter"
          />
        </div>
        <footer class="py-3 px-4 flex justify-end gap-2 bg-neutral-25 border-t border-x-0 border-b-0 border-solid border-neutral-100">
          <button
            v-if="top.type !== 'alert'"
            class="btn gd-btn bg-transparent text-neutral-600 border-transparent hover:bg-neutral-100 hover:text-neutral-800"
            @click="onCancel"
          >
            {{ top.cancelLabel || t('common.cancel') }}
          </button>
          <button
            v-if="top.type === 'confirm3' && top.extraLabel"
            class="btn gd-btn bg-transparent text-neutral-600 border-transparent hover:bg-neutral-100 hover:text-neutral-800"
            @click="onExtra"
          >
            {{ top.extraLabel }}
          </button>
          <button
            v-if="top.type !== 'select'"
            ref="okBtn"
            class="btn gd-btn"
            :class="top.danger
              ? 'bg-danger text-white border-danger hover:bg-danger-dark hover:border-danger-dark focus-visible:outline focus-visible:outline-2 focus-visible:outline-danger-light focus-visible:outline-offset-2'
              : 'bg-primary text-white border-primary hover:bg-primary-600 hover:border-primary-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary-300 focus-visible:outline-offset-2'"
            :disabled="confirmDisabled"
            @click="onConfirm"
          >
            {{ top.confirmLabel || t('common.confirm') }}
          </button>
        </footer>
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import { computed, ref, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDialogStore } from '@/stores/dialogStore'
import { pushModal, popModal, isTopModal } from '@/utils/modalStack'

const { t } = useI18n()
const store = useDialogStore()
const top = computed(() => store.stack[store.stack.length - 1] ?? null)
const okBtn = ref<HTMLButtonElement | null>(null)
const inputEl = ref<HTMLInputElement | null>(null)
const inputVal = ref('')

const defaultTitle = computed(() => (top.value?.type === 'confirm' || top.value?.type === 'confirm3' ? t('dialog.titleConfirm') : t('dialog.titleAlert')))

// With prompt plus requireMatch, confirm enables only on an exact match.
const confirmDisabled = computed(() =>
  top.value?.type === 'prompt' && top.value.requireMatch != null && inputVal.value !== top.value.requireMatch,
)

// The Enter that accepts an IME composition is not the Enter that confirms (RLY-5-67). Worse here
// than elsewhere: `v-model` does not sync while a composition is open, so confirming on that key
// would answer with the text **missing its last 한글 syllable**.
function onEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  onConfirm()
}
function onConfirm() {
  if (confirmDisabled.value) return
  if (top.value?.type === 'prompt') { store.answer(inputVal.value); return }
  store.answer(top.value?.type === 'confirm3' ? 'confirm' : true)
}
function onCancel() {
  if (top.value?.type === 'prompt' || top.value?.type === 'select') { store.answer(null); return }
  store.answer(top.value?.type === 'confirm3' ? 'cancel' : false)
}
function onExtra() {
  store.answer('extra')
}

// While the dialog is up it holds the top of modalStack, so modals and the sidebar below it yield ESC.
let modalStackId = 0
watch(
  () => store.stack.length,
  (n) => {
    if (n > 0 && !modalStackId) modalStackId = pushModal()
    else if (n === 0 && modalStackId) { popModal(modalStackId); modalStackId = 0 }
  },
)
function onEscKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (!modalStackId || !isTopModal(modalStackId)) return
  e.stopPropagation()
  onCancel()
}
onMounted(() => window.addEventListener('keydown', onEscKeydown))
onUnmounted(() => window.removeEventListener('keydown', onEscKeydown))

watch(top, async (v) => {
  if (v) {
    inputVal.value = v.defaultValue ?? ''
    await nextTick()
    if (v.type === 'prompt') inputEl.value?.focus()
    else okBtn.value?.focus()
  }
})
</script>

<style lang="scss" scoped>
// The base box comes from the global .btn shortcut. Only the border stays local because the global .btn is
// border-none, while these buttons set only the border *color* through utilities (border-primary/border-danger/
// border-transparent) — the width and style have to be kept here for that color to be visible at all.
.gd-btn { border: 1px solid transparent; }

// Vue <transition> hooks — the enter and leave animations stay in scoped styles.
.gd-fade-enter-active, .gd-fade-leave-active {
  transition: opacity 0.12s ease;
  .gd-modal { transition: transform 0.12s ease; }
}
.gd-fade-enter-from, .gd-fade-leave-to {
  opacity: 0;
  .gd-modal { transform: scale(0.97); }
}
</style>
