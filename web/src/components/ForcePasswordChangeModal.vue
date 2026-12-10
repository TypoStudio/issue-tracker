<template>
  <!-- A mandatory password-change gate: it can't be dismissed by closing or clicking the overlay, and completing the change means logging in again. -->
  <div class="fixed inset-0 flex justify-center items-center z-[2000] p-8" style="background: rgba(26,29,36,0.75)">
    <div class="bg-neutral-0 rounded-lg w-full max-w-[420px] flex flex-col overflow-hidden">
      <div class="py-3 px-4 border-b border-x-0 border-t-0 border-solid border-neutral-100">
        <h3 class="m-0 text-md font-semibold text-neutral-800">{{ t('components.forcePw.title') }}</h3>
      </div>
      <div class="pt-3 px-4 pb-3 flex flex-col gap-3">
        <p class="m-0 text-sm text-neutral-600">{{ t('components.forcePw.desc') }}</p>
        <input v-model="cur" type="password" class="w-full px-2.5 py-2 text-sm border border-solid border-neutral-200 rounded-md outline-none focus:border-primary-400" :placeholder="t('components.forcePw.current')" autocomplete="current-password" />
        <input v-model="next1" type="password" class="w-full px-2.5 py-2 text-sm border border-solid border-neutral-200 rounded-md outline-none focus:border-primary-400" :placeholder="t('components.forcePw.new')" autocomplete="new-password" />
        <input v-model="next2" type="password" class="w-full px-2.5 py-2 text-sm border border-solid border-neutral-200 rounded-md outline-none focus:border-primary-400" :placeholder="t('components.forcePw.confirm')" autocomplete="new-password" @keyup.enter="submit" />
        <p v-if="err" class="m-0 text-xs text-danger-dark">{{ err }}</p>
      </div>
      <div class="py-3 px-4 flex justify-end gap-2 bg-neutral-25 border-t border-x-0 border-b-0 border-solid border-neutral-100">
        <button type="button" class="btn btn-text" :disabled="busy" @click="doLogout">{{ t('components.forcePw.logout') }}</button>
        <button type="button" class="btn btn-primary" :disabled="busy" @click="submit">
          <span v-if="busy" class="btn-spin"></span>{{ t('components.forcePw.submit') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { patch } from '@/api/client'
import { useAuthStore } from '@/stores/authStore'

const { t } = useI18n()
const router = useRouter()
const authStore = useAuthStore()

const cur = ref('')
const next1 = ref('')
const next2 = ref('')
const busy = ref(false)
const err = ref('')

const doLogout = async () => {
  await authStore.logout()
  router.push('/login')
}

const submit = async () => {
  if (busy.value) return
  err.value = ''
  if (!cur.value || !next1.value) { err.value = t('components.forcePw.errRequired'); return }
  if (next1.value !== next2.value) { err.value = t('components.forcePw.errMismatch'); return }
  busy.value = true
  try {
    await patch('/auth/me/password', { currentPassword: cur.value, newPassword: next1.value })
    // Changing the password invalidates the existing token, so a fresh login is required.
    await authStore.logout()
    router.push('/login')
  } catch (e: any) {
    err.value = e?.message || t('components.forcePw.errFailed')
  } finally {
    busy.value = false
  }
}
</script>
