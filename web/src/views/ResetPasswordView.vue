<template>
  <div class="auth-page">
    <div class="auth-card">
      <div class="auth-brand">
        <img src="/logo.svg" alt="Issue Tracker" class="brand-logo" />
        <h1>Issue Tracker</h1>
        <p>{{ $t('auth.reset.tagline') }}</p>
      </div>

      <!-- 1) Request a reset link by email -->
      <form v-if="mode === 'request'" @submit.prevent="handleRequest" class="auth-form">
        <div class="form-group">
          <label>{{ $t('auth.login.email') }}</label>
          <input v-model="email" type="email" required placeholder="email@example.com" class="field" />
        </div>
        <div v-if="error" class="error-msg">{{ error }}</div>
        <div v-if="sent" class="info-msg">
          {{ $t('auth.reset.sent') }}
          <p v-if="devLink" class="dev-link">
            <RouterLink :to="devLinkPath">{{ $t('auth.reset.devOpen') }}</RouterLink>
          </p>
        </div>
        <button type="submit" class="btn btn-lg btn-primary" :disabled="submitting || sent">
          {{ submitting ? $t('auth.reset.sending') : $t('auth.reset.sendLink') }}
        </button>
      </form>

      <!-- 2) Set a new password using the token from the link -->
      <form v-else @submit.prevent="handleConfirm" class="auth-form">
        <div class="form-group">
          <label>{{ $t('auth.reset.newPassword') }}</label>
          <input v-model="newPassword" type="password" required minlength="8" :placeholder="$t('auth.password.rule')" class="field" />
        </div>
        <div class="form-group">
          <label>{{ $t('auth.reset.confirmPassword') }}</label>
          <input v-model="confirmPassword" type="password" required class="field" />
        </div>
        <div v-if="error" class="error-msg">{{ error }}</div>
        <div v-if="done" class="info-msg">{{ $t('auth.reset.done') }}</div>
        <button type="submit" class="btn btn-lg btn-primary" :disabled="submitting || done">
          {{ submitting ? $t('auth.reset.saving') : $t('auth.reset.save') }}
        </button>
      </form>

      <div class="auth-footer">
        <RouterLink to="/login" class="auth-link">{{ $t('auth.reset.backToLogin') }}</RouterLink>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useRoute, useRouter, RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '@/stores/authStore'
import { isStrongPassword } from '@/utils/password'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const authStore = useAuthStore()

const uid = computed(() => String(route.query.uid || ''))
const token = computed(() => String(route.query.token || ''))
const mode = computed<'request' | 'confirm'>(() => (uid.value && token.value ? 'confirm' : 'request'))

const email = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const submitting = ref(false)
const sent = ref(false)
const done = ref(false)
const error = ref('')
const devLink = ref('')

// devLink is an absolute URL; route through the SPA so the confirm form opens.
const devLinkPath = computed(() => {
  try {
    const u = new URL(devLink.value)
    return { path: u.pathname, query: Object.fromEntries(u.searchParams.entries()) }
  } catch { return { path: '/reset-password' } }
})

const handleRequest = async () => {
  error.value = ''
  submitting.value = true
  const res = await authStore.requestPasswordReset(email.value)
  submitting.value = false
  if (!res.ok) { error.value = res.error || t('auth.reset.failed'); return }
  sent.value = true
  if (res.devLink) devLink.value = res.devLink
}

const handleConfirm = async () => {
  error.value = ''
  if (newPassword.value !== confirmPassword.value) {
    error.value = t('auth.reset.mismatch')
    return
  }
  if (!isStrongPassword(newPassword.value)) {
    error.value = t('auth.password.rule')
    return
  }
  submitting.value = true
  const res = await authStore.resetPassword(uid.value, token.value, newPassword.value)
  submitting.value = false
  if (!res.ok) { error.value = res.error || t('auth.reset.failed'); return }
  done.value = true
  setTimeout(() => router.push('/login'), 1500)
}
</script>

<style scoped>
.auth-page { display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 1rem; }
.auth-card { width: 100%; max-width: 360px; padding: 2rem; border-radius: var(--radius-lg); background: var(--neutral-0); box-shadow: var(--shadow-md); }
.auth-brand { text-align: center; margin-bottom: 1.5rem; }
.brand-logo { width: 48px; height: 48px; }
.auth-brand h1 { font-size: 1.25rem; margin: .5rem 0 .25rem; }
.auth-brand p { color: var(--neutral-500); font-size: .875rem; }
.auth-form { display: flex; flex-direction: column; gap: 1rem; }
.form-group { display: flex; flex-direction: column; gap: .35rem; }
.form-group label { font-size: .8rem; color: var(--neutral-600); }
.field { padding: .6rem .75rem; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0); color: var(--neutral-900); }
.error-msg { color: var(--danger-base); font-size: .85rem; }
.info-msg { color: var(--success-base); font-size: .85rem; }
.dev-link { margin-top: .5rem; word-break: break-all; }
.auth-footer { margin-top: 1.25rem; text-align: center; }
.auth-link { color: var(--primary-500); text-decoration: none; font-size: .85rem; }
</style>
