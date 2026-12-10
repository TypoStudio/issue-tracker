<template>
  <div v-if="show" class="fixed inset-0 flex items-end justify-center z-[9999] p-4 backdrop-blur-[4px]" style="background: var(--overlay-modal)" @click.self="dismiss">
    <div class="flex flex-col items-center gap-3 w-full max-w-[360px] bg-neutral-0 rounded-xl p-5 shadow-xl">
      <div class="w-14 h-14 flex items-center justify-center bg-primary-50 rounded-lg">
        <img src="/logo.svg" alt="Issue Tracker" width="48" height="48" />
      </div>
      <div class="text-center">
        <strong class="block mb-1 text-md text-neutral-900">{{ t('views.pwaInstall.title') }}</strong>
        <p class="m-0 text-sm text-neutral-500">{{ t('views.pwaInstall.description') }}</p>
      </div>
      <div class="flex gap-2 w-full">
        <button class="flex-1 p-2.5 border-none rounded-md text-sm font-semibold cursor-pointer bg-primary text-white hover:bg-primary-600" @click="install">{{ t('views.pwaInstall.install') }}</button>
        <button class="flex-1 p-2.5 border-none rounded-md text-sm font-semibold cursor-pointer bg-neutral-100 text-neutral-600 hover:bg-neutral-200" @click="dismiss">{{ t('views.pwaInstall.cancel') }}</button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDialog } from '@/stores/dialogStore'
const { t } = useI18n()
const dialog = useDialog()

const show = ref(false)
let deferredPrompt: any = null
let showTimer: ReturnType<typeof setTimeout> | null = null

const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || (('standalone' in navigator) && (navigator as any).standalone)
const onBeforeInstallPrompt = (e: Event) => {
  e.preventDefault()
  deferredPrompt = e
}

onMounted(() => {
  if (isInstalled()) return

  window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt)

  // auto popup: only once, ever
  if (!localStorage.getItem('pwa-dismissed')) {
    // beforeinstallprompt fires asynchronously, so add a small delay
    showTimer = setTimeout(() => {
      show.value = true
      showTimer = null
      localStorage.setItem('pwa-dismissed', String(Date.now()))
    }, 500)
  }
})
onUnmounted(() => {
  window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt)
  if (showTimer) clearTimeout(showTimer)
})

const openPrompt = () => {
  if (isInstalled()) {
    dialog.alert({ message: t('views.pwaInstall.alreadyInstalled') })
    return
  }
  show.value = true
}

const install = async () => {
  if (deferredPrompt) {
    deferredPrompt.prompt()
    const { outcome } = await deferredPrompt.userChoice
    if (outcome === 'accepted') {
      show.value = false
    }
    deferredPrompt = null
  } else {
    const isIos = /iphone|ipad|ipod/.test(navigator.userAgent.toLowerCase())
    if (isIos) {
      dialog.alert({ message: t('views.pwaInstall.iosHint') })
    } else {
      dialog.alert({ message: t('views.pwaInstall.browserHint') })
    }
    show.value = false
  }
  localStorage.setItem('pwa-dismissed', String(Date.now()))
}

const dismiss = () => {
  show.value = false
  localStorage.setItem('pwa-dismissed', String(Date.now()))
}

defineExpose({ openPrompt })
</script>
