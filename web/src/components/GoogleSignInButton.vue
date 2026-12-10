<template>
  <div ref="host" class="gsi-host" :class="{ 'gsi-disabled': disabled }"></div>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { loadGoogleIdentity, type GoogleIdApi } from '@/utils/googleIdentity'
import { getLocale } from '@/i18n'

const props = defineProps<{
  clientId: string
  /** Also show the One Tap prompt on mount. */
  oneTap?: boolean
  disabled?: boolean
  text?: 'signin_with' | 'signup_with' | 'continue_with'
}>()
const emit = defineEmits<{ credential: [idToken: string]; fail: [] }>()

const host = ref<HTMLElement | null>(null)
let api: GoogleIdApi | null = null

// The label and width are baked into the rendered iframe, so any change means a full re-render.
function render() {
  const el = host.value
  if (!api || !el) return
  el.innerHTML = ''
  const dark = document.documentElement.dataset.theme === 'dark'
  api.renderButton(el, {
    type: 'standard',
    theme: dark ? 'filled_black' : 'outline',
    size: 'large',
    shape: 'rectangular',
    text: props.text || 'signin_with',
    logo_alignment: 'center',
    // GIS only accepts a pixel width, capped at 400 — take it from the slot the button sits in.
    width: Math.min(400, Math.max(200, Math.round(el.offsetWidth || 320))),
    locale: getLocale(),
  })
}

onMounted(async () => {
  try {
    api = await loadGoogleIdentity()
  } catch {
    emit('fail')
    return
  }
  api.initialize({
    client_id: props.clientId,
    callback: res => { if (res?.credential) emit('credential', res.credential) },
    // Never auto_select: someone who just signed out must not be signed straight back in.
    auto_select: false,
    cancel_on_tap_outside: true,
    // FedCM keeps both One Tap and the button's account chooser inside a browser-native dialog.
    // Browsers without FedCM still open a popup for the button; One Tap never does.
    use_fedcm_for_prompt: true,
    use_fedcm_for_button: true,
    context: 'signin',
  })
  await nextTick()
  render()
  if (props.oneTap) api.prompt()
})

onBeforeUnmount(() => { api?.cancel() })

watch(() => getLocale(), render)
</script>

<style scoped lang="scss">
.gsi-host {
  display: flex;
  justify-content: center;
  width: 100%;
  min-height: 40px;
}
.gsi-disabled {
  opacity: 0.6;
  pointer-events: none;
}
</style>
