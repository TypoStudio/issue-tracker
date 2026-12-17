<template>
  <div class="auth-page">
    <StarfieldBackground />
    <div class="auth-card">
      <label class="lang-select" :title="$t('views.userProfile.locale.label')">
        <LangIcon :size="14" />
        <select :value="currentLocale" @change="onLocaleChange" :aria-label="$t('views.userProfile.locale.label')">
          <option value="ko">{{ $t('views.userProfile.locale.ko') }}</option>
          <option value="en">{{ $t('views.userProfile.locale.en') }}</option>
          <option value="ja">{{ $t('views.userProfile.locale.ja') }}</option>
        </select>
      </label>
      <div class="auth-brand">
        <img src="/logo.svg" alt="Issue Tracker" class="brand-logo" />
        <h1>Issue Tracker</h1>
        <p>{{ $t('auth.login.tagline') }}</p>
      </div>

      <!-- Desktop hand-off: this page is open in the system browser purely to bounce the
           authorization code back to the app over sitk://. Nothing to sign in to here. -->
      <!-- Standalone (IST-86-5) has no sign-in: only this app's window has its token. -->
      <template v-if="isStandalone">
        <div class="api-down">
          <p class="api-down-title">{{ $t('auth.login.standaloneTitle') }}</p>
          <p class="api-down-hint">{{ $t('auth.login.standaloneHint') }}</p>
        </div>
      </template>
      <template v-else-if="relayingToApp">
        <div class="api-down">
          <p class="api-down-title">{{ $t('auth.login.desktopRelayTitle') }}</p>
          <p class="api-down-hint">{{ $t('auth.login.desktopRelayHint') }}</p>
        </div>
      </template>
      <template v-else-if="apiDown">
        <div class="api-down">
          <svg class="api-down-icon" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24" width="40" height="40" v-html="actionIcon('alert')"></svg>
          <p class="api-down-title">{{ $t('auth.login.apiDownTitle') }}</p>
          <p class="api-down-hint">{{ $t('auth.login.apiDownHint') }}</p>
          <button type="button" class="btn btn-lg btn-primary" :disabled="checkingApi" @click="retryHealth">
            {{ checkingApi ? $t('auth.login.apiChecking') : $t('auth.login.apiRetry') }}
          </button>
        </div>
      </template>
      <template v-else>
      <form @submit.prevent="handleLogin" class="auth-form">
        <div class="form-group email-group">
          <label>{{ $t('auth.login.email') }}</label>
          <input
            v-model="email"
            type="email"
            required
            placeholder="email@example.com"
            class="field"
            @focus="openEmailList"
            @input="onEmailInput"
            @keydown="onEmailKeydown"
            @blur="showEmailList = false"
          />
          <ul v-if="showEmailList && filteredEmails.length" class="email-list">
            <li v-for="(addr, i) in filteredEmails" :key="addr" class="email-row" :class="{ active: i === emailIndex }">
              <!-- mousedown.prevent: keep the focus on the field so @blur doesn't close the list first -->
              <button type="button" class="email-pick" @mousedown.prevent="pickEmail(addr)" @mousemove="emailIndex = i">{{ addr }}</button>
              <button type="button" class="email-forget" :title="$t('auth.login.forgetEmail')" :aria-label="$t('auth.login.forgetEmail')" @mousedown.prevent="forgetEmail(addr)">&times;</button>
            </li>
          </ul>
        </div>
        <div class="form-group">
          <label>{{ $t('auth.login.password') }}</label>
          <input ref="passwordInput" v-model="password" type="password" required :placeholder="$t('auth.login.passwordPlaceholder')" class="field" />
        </div>
        <div v-if="error" class="error-msg">{{ error }}</div>
        <button type="submit" class="btn btn-lg btn-primary" :disabled="busy">
          <span v-if="submitting" class="btn-spinner" aria-hidden="true"></span>
          {{ submitting ? $t('auth.login.submitting') : $t('auth.login.submit') }}
        </button>
      </form>

      <template v-if="GOOGLE_CLIENT_ID || SLACK_CLIENT_ID">
        <div class="auth-divider"><span>{{ $t('auth.login.or') }}</span></div>

        <!-- Exactly one of these is ever on screen. While a sign-in is under way the button becomes
             the way out of it, so a browser round trip nobody finishes is not a dead end. -->
        <button
          v-if="googleAvailable && oauthPending === 'google'"
          type="button"
          class="btn-google"
          @click="cancelOauth"
        >
          <span class="btn-spinner" aria-hidden="true"></span>
          {{ tauri ? $t('auth.login.waitingBrowser') : $t('auth.login.submitting') }}
          <span v-if="tauri" class="btn-cancel">{{ $t('auth.login.cancelSignIn') }}</span>
        </button>
        <GoogleSignInButton
          v-else-if="googleAvailable && !tauri && !gsiFailed"
          :client-id="GOOGLE_CLIENT_ID"
          one-tap
          :disabled="busy"
          @credential="onGoogleCredential"
          @fail="gsiFailed = true"
        />
        <button v-else-if="googleAvailable" class="btn-google" @click="handleGoogleLogin" :disabled="busy">
          <svg viewBox="0 0 24 24" width="18" height="18">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          {{ $t('auth.login.google') }}
        </button>

        <button
          v-if="SLACK_CLIENT_ID && oauthPending === 'slack'"
          type="button"
          class="btn-slack"
          @click="cancelOauth"
        >
          <span class="btn-spinner" aria-hidden="true"></span>
          {{ tauri ? $t('auth.login.waitingBrowser') : $t('auth.login.submitting') }}
          <span v-if="tauri" class="btn-cancel">{{ $t('auth.login.cancelSignIn') }}</span>
        </button>
        <button v-else-if="SLACK_CLIENT_ID" class="btn-slack" @click="handleSlackLogin" :disabled="busy">
          <svg viewBox="0 0 24 24" width="18" height="18">
            <path d="M5.042 15.165a2.528 2.528 0 01-2.52 2.523A2.528 2.528 0 010 15.165a2.527 2.527 0 012.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 012.521-2.52 2.527 2.527 0 012.521 2.52v6.313A2.528 2.528 0 018.834 24a2.528 2.528 0 01-2.521-2.522v-6.313z" fill="#E01E5A"/>
            <path d="M8.834 5.042a2.528 2.528 0 01-2.521-2.52A2.528 2.528 0 018.834 0a2.528 2.528 0 012.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 012.521 2.521 2.528 2.528 0 01-2.521 2.521H2.522A2.528 2.528 0 010 8.834a2.528 2.528 0 012.522-2.521h6.312z" fill="#36C5F0"/>
            <path d="M18.956 8.834a2.528 2.528 0 012.522-2.521A2.528 2.528 0 0124 8.834a2.528 2.528 0 01-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 01-2.523 2.521 2.527 2.527 0 01-2.52-2.521V2.522A2.527 2.527 0 0115.165 0a2.528 2.528 0 012.523 2.522v6.312z" fill="#2EB67D"/>
            <path d="M15.165 18.956a2.528 2.528 0 012.523 2.522A2.528 2.528 0 0115.165 24a2.527 2.527 0 01-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 01-2.52-2.523 2.526 2.526 0 012.52-2.52h6.313A2.527 2.527 0 0124 15.165a2.528 2.528 0 01-2.522 2.523h-6.313z" fill="#ECB22E"/>
          </svg>
          {{ $t('auth.login.slack') }}
        </button>
      </template>

      <div v-if="showSignupLink" class="auth-footer">
        {{ $t('auth.login.noAccount') }} <RouterLink to="/signup" class="auth-link">{{ $t('auth.login.signupLink') }}</RouterLink>
      </div>
      <div v-else class="auth-footer auth-hint">{{ $t('auth.login.inviteOnly') }}</div>
      <div class="auth-footer">
        <RouterLink to="/reset-password" class="auth-link">{{ $t('auth.login.forgot') }}</RouterLink>
      </div>
      <button v-if="!isInstalled && !tauri" class="pwa-install-btn" @click="pwaRef?.openPrompt()">
        <svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('download')"></svg>
        {{ $t('auth.login.appInstall') }}
      </button>
      </template>
      <div class="auth-footer auth-legal">
        <RouterLink to="/terms" class="auth-legal-link">{{ $t('auth.login.terms') }}</RouterLink>
        <span class="auth-legal-sep" aria-hidden="true">·</span>
        <RouterLink to="/privacy" class="auth-legal-link">{{ $t('auth.login.privacy') }}</RouterLink>
      </div>
    </div>
    <PwaInstallPrompt v-if="!tauri" ref="pwaRef" />
    <OrgSelectModal v-if="showOrgSelect" :memberships="orgStore.memberships" @select="onOrgSelected" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, inject, type Ref } from 'vue'
import { useRouter, RouterLink } from 'vue-router'
import { checkApiHealth, get } from '@/api/client'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '@/stores/authStore'
import { isStandalone } from '@/utils/standalone'
import { runtimeSetting } from '@/utils/runtimeConfig'
import { useIssueStore } from '@/stores/issueStore'
import { useOrgStore, SYSTEM_ORG_SLUG } from '@/stores/orgStore'
import OrgSelectModal from '@/components/OrgSelectModal.vue'
import GoogleSignInButton from '@/components/GoogleSignInButton.vue'
import PwaInstallPrompt from '@/components/PwaInstallPrompt.vue'
import StarfieldBackground from '@/components/StarfieldBackground.vue'
import LangIcon from '@/components/LangIcon.vue'
import { isTauri, invoke } from '@/utils/tauri'
import { setLocale, getLocale, type SupportedLocale } from '@/i18n'
import { actionIcon } from '@/utils/uiIcons'

const { t } = useI18n()
const tauri = isTauri()

const currentLocale = ref<SupportedLocale>(getLocale())
function onLocaleChange(e: Event) {
  const v = (e.target as HTMLSelectElement).value as SupportedLocale
  currentLocale.value = v
  setLocale(v)
}

const GOOGLE_CLIENT_ID = runtimeSetting('googleClientId', import.meta.env.VITE_GOOGLE_CLIENT_ID)
const SLACK_CLIENT_ID = runtimeSetting('slackClientId', import.meta.env.VITE_SLACK_CLIENT_ID)
const SLACK_STATE_KEY = 'slack-oauth-state'

const isInstalled = window.matchMedia('(display-mode: standalone)').matches || (('standalone' in navigator) && (navigator as any).standalone)
const pwaRef = ref<InstanceType<typeof PwaInstallPrompt> | null>(null)
const authStore = useAuthStore()
const issueStore = useIssueStore()
const orgStore = useOrgStore()
const showIntro = inject<Ref<boolean>>('showIntro')
const router = useRouter()
// Addresses that have signed in on this device, most recent first. Passwords are never kept.
const EMAIL_HISTORY_KEY = 'login-emails'
const EMAIL_HISTORY_MAX = 5

function loadEmailHistory(): string[] {
  const raw = localStorage.getItem(EMAIL_HISTORY_KEY)
  if (raw) {
    try {
      const list = JSON.parse(raw)
      if (Array.isArray(list)) return list.filter((v: unknown): v is string => typeof v === 'string')
    } catch { /* corrupt entry — fall through to the single-address key below */ }
  }
  // Older builds remembered only the last address.
  const legacy = localStorage.getItem('login-email')
  return legacy ? [legacy] : []
}

const emailHistory = ref<string[]>(loadEmailHistory())
const email = ref(emailHistory.value[0] || '')
const password = ref('')
const passwordInput = ref<HTMLInputElement | null>(null)
const showEmailList = ref(false)
const emailIndex = ref(-1)

// Filter on what was typed, not on the field, which starts out prefilled with the most recent
// address: matching against that left every entry filtered out and the list permanently empty.
const emailQuery = ref<string | null>(null)
const filteredEmails = computed(() => {
  const q = (emailQuery.value ?? '').trim().toLowerCase()
  if (!q) return emailHistory.value
  return emailHistory.value.filter(a => a.toLowerCase().includes(q))
})

function openEmailList() {
  emailIndex.value = -1
  showEmailList.value = true
}

function onEmailInput() {
  emailQuery.value = email.value
  openEmailList()
}

function pickEmail(addr: string) {
  email.value = addr
  // Back to "untouched": focusing the field again offers the whole list rather than just this one.
  emailQuery.value = null
  showEmailList.value = false
  passwordInput.value?.focus()
}

function rememberEmail(addr: string) {
  emailHistory.value = [addr, ...emailHistory.value.filter(a => a !== addr)].slice(0, EMAIL_HISTORY_MAX)
  localStorage.setItem(EMAIL_HISTORY_KEY, JSON.stringify(emailHistory.value))
}

function forgetEmail(addr: string) {
  emailHistory.value = emailHistory.value.filter(a => a !== addr)
  localStorage.setItem(EMAIL_HISTORY_KEY, JSON.stringify(emailHistory.value))
  emailIndex.value = -1
}

// Enter with nothing highlighted falls through to the form, so typing an address still submits.
function onEmailKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') { showEmailList.value = false; return }
  const list = filteredEmails.value
  if (!showEmailList.value || !list.length) return
  if (e.key === 'ArrowDown') { e.preventDefault(); emailIndex.value = (emailIndex.value + 1) % list.length }
  else if (e.key === 'ArrowUp') { e.preventDefault(); emailIndex.value = (emailIndex.value - 1 + list.length) % list.length }
  else if (e.key === 'Enter' && emailIndex.value >= 0) {
    e.preventDefault()
    const picked = list[emailIndex.value]
    if (picked) pickEmail(picked)
  }
}
const error = ref('')
// `submitting` is the email form's own. A sign-in through Google or Slack is tracked separately so
// that the button doing the work is the one that shows it — one shared flag put a spinner on every
// button at once, and left the reader unable to tell which one they had pressed.
const submitting = ref(false)
const oauthPending = ref<'' | 'google' | 'slack'>('')
// Every way in is blocked while any one of them is under way.
const busy = computed(() => submitting.value || oauthPending.value !== '')
// A cancelled round trip comes back as an error; it is the user's own doing, so it is not shown.
let oauthCancelled = false

/** Give up on a sign-in opened in the browser. The shell stops waiting straight away, so the form
 *  comes back rather than sitting behind a flow nobody is going to finish. */
const cancelOauth = async () => {
  oauthCancelled = true
  oauthPending.value = ''
  error.value = ''
  if (tauri) {
    try { await invoke('cancel_oauth') } catch { /* nothing was waiting */ }
  }
}
// API liveness — on failure, show an error notice instead of the login form.
const apiDown = ref(false)
const checkingApi = ref(false)
// The signup link appears only for a single/default org (open mode) or a fresh install; otherwise signup is invite-only.
const showSignupLink = ref(false)

// Reads and consumes, once, the intent SignupView stashed in sessionStorage when it started an OAuth signup.
// The Google and Slack buttons on the login screen are always in login mode — they never auto-create an account.
const SIGNUP_OAUTH_KEY = 'signup-oauth-intent'
function takeOAuthOpts(): { mode?: 'login' | 'signup'; inviteToken?: string } {
  const raw = sessionStorage.getItem(SIGNUP_OAUTH_KEY)
  if (!raw) return {}
  sessionStorage.removeItem(SIGNUP_OAUTH_KEY)
  try {
    const parsed = JSON.parse(raw)
    return { mode: 'signup', inviteToken: parsed?.invite || undefined }
  } catch { return {} }
}
function oauthErrorMessage(result: { error?: string; errorCode?: string }): string {
  if (result.errorCode === 'ACCOUNT_NOT_FOUND') return t('auth.login.accountNotFound')
  return result.error || ''
}

// State for the post-login org picker. memberships are already loaded by authStore.login* before it returns.
const showOrgSelect = ref(false)

// Boot by way of the intro screen — the common tail of every login path.
function finalizeLogin() {
  // A user due for a forced password reset stays on the login screen rather than entering the app.
  // App.vue's ForcePasswordChangeModal opens over it; after changing or signing out they log in again.
  if (authStore.currentUser?.mustChangePassword) { showOrgSelect.value = false; submitting.value = false; return }
  if (showIntro) showIntro.value = true
  router.push('/')
  issueStore.loadMeta()
}

// After a successful login: several orgs raise the picker; a single org, or one pinned as "always open first", goes straight in.
// The system org (platform admins only) is not counted, so an admin with one org of their own goes straight into it.
function proceedAfterLogin() {
  const memberships = orgStore.memberships
  const own = memberships.filter(m => m.slug !== SYSTEM_ORG_SLUG)
  if (own.length <= 1) {
    if (own.length === 1) orgStore.setActiveOrgId(own[0]!.orgId)
    finalizeLogin()
    return
  }
  const pinned = orgStore.preferredOrgId
  if (pinned && memberships.some(m => m.orgId === pinned)) {
    orgStore.setActiveOrgId(pinned)
    finalizeLogin()
    return
  }
  showOrgSelect.value = true
}

function onOrgSelected(orgId: string, remember: boolean) {
  orgStore.setActiveOrgId(orgId)
  if (remember) orgStore.pinPreferredOrg(orgId)
  else orgStore.clearPreferredOrg()
  showOrgSelect.value = false
  finalizeLogin()
}

// Custom scheme the desktop shell listens on, and the state prefix it stamps on its own attempts.
const APP_SCHEME = 'sitk'
const DESKTOP_STATE_PREFIX = 'sitk_'
const relayingToApp = ref(false)

// Returns true when this page load is a desktop hand-off and nothing else should run.
function relayDesktopOAuth(): boolean {
  const path = window.location.pathname
  if (path !== '/oauth' && path !== '/oauth/slack') return false
  const params = new URLSearchParams(window.location.search)
  const state = params.get('state') || ''
  if (!state.startsWith(DESKTOP_STATE_PREFIX)) return false

  const code = params.get('code')
  const err = params.get('error')
  if (!code && !err) return false

  const forward = new URLSearchParams({ state, ...(code ? { code } : {}), ...(err ? { error: err } : {}) })
  relayingToApp.value = true
  window.location.href = `${APP_SCHEME}://oauth?${forward.toString()}`
  return true
}

// auto-process token after OAuth redirect
async function retryHealth() {
  if (checkingApi.value) return
  checkingApi.value = true
  const up = await checkApiHealth()
  checkingApi.value = false
  // Once recovered, reload the page so the mount flow — policy lookup and OAuth callback handling — runs from the top.
  if (up) window.location.reload()
}

onMounted(async () => {
  // Desktop hand-off, before anything else: Google will not redirect to a custom scheme, so the
  // desktop shell points it here and this page bounces the result to the app. The destination is
  // hardcoded and only `code`/`error` travel with it, so this cannot be turned into an open
  // redirect; the `sitk_` state prefix is what marks the attempt as a desktop one.
  if (relayDesktopOAuth()) return

  // Check that the API server is up first — if not, hide the form and show only the error notice.
  checkingApi.value = true
  const up = await checkApiHealth()
  checkingApi.value = false
  if (!up) { apiDown.value = true; return }

  // The policy for showing the signup link (a single/default org, or a fresh install). Settled before callback handling.
  try {
    const policy = await authStore.fetchSignupPolicy()
    showSignupLink.value = policy.openSignup || policy.needsSetup
  } catch { /* ignore */ }

  // The desktop shell signs in through its own "Desktop app" OAuth client, which the server owns.
  if (tauri) {
    try {
      const cfg = await get<{ google: { clientId: string } | null }>('/auth/oauth/desktop-config', { silent: true })
      desktopGoogleClientId.value = cfg?.google?.clientId || ''
    } catch { /* button stays hidden */ }
  }

  // if opened as a popup, the parent window handles the token — ignore here
  if (window.opener) return

  const hash = window.location.hash
  const query = window.location.search

  // Slack callback (full redirect in PWA standalone mode)
  if (window.location.pathname === '/oauth/slack') {
    const params = new URLSearchParams(query)
    const code = params.get('code')
    const state = params.get('state') || ''
    const slackError = params.get('error')
    if (slackError) { error.value = t('views.login.slackAuthFailed', { error: slackError }); return }
    if (code) {
      const savedState = sessionStorage.getItem(SLACK_STATE_KEY)
      sessionStorage.removeItem(SLACK_STATE_KEY)
      if (savedState && state !== savedState) { error.value = t('views.login.slackStateMismatch'); return }
      const redirectUri = window.location.origin + '/oauth/slack'
      submitting.value = true
      const result = await authStore.slackLogin(code, redirectUri, takeOAuthOpts())
      if (result.ok) { proceedAfterLogin() }
      else { submitting.value = false; error.value = oauthErrorMessage(result) }
    }
    return
  }

  // auto-login failed (prompt=none error) → retry with account selection
  if (query.includes('error=') || hash.includes('error=')) {
    const redirectUri = window.location.origin + '/oauth'
    const scope = 'openid email profile'
    const fallbackUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=token id_token&scope=${encodeURIComponent(scope)}&nonce=${Date.now()}&prompt=select_account`
    window.location.href = fallbackUrl
    return
  }

  if (hash && hash.includes('id_token=')) {
    const params = new URLSearchParams(hash.substring(1))
    const idToken = params.get('id_token')
    if (idToken) {
      submitting.value = true
      const result = await authStore.googleLogin(idToken, takeOAuthOpts())
      if (result.ok) { proceedAfterLogin() }
      else { submitting.value = false; error.value = oauthErrorMessage(result) }
    }
  }
})

const handleLogin = async () => {
  error.value = ''
  submitting.value = true
  const result = await authStore.login(email.value, password.value)
  // On success submitting stays true — the button must not be clickable again until routing and loadMeta finish.
  if (result.ok) { rememberEmail(email.value); proceedAfterLogin() }
  else { submitting.value = false; error.value = result.error! }
}

// Google OAuth
// Same OAuth client as the web login; fetched from the server since the desktop shell is not
// built per deployment and has no VITE_ env of its own.
const desktopGoogleClientId = ref('')
const googleAvailable = computed(() => (tauri ? !!desktopGoogleClientId.value : !!GOOGLE_CLIENT_ID))

// The browser signs in through Google Identity Services: the button and One Tap live in a Google
// iframe and deliver the ID token through a callback, so no popup and no redirect are involved.
// If the gsi/client script can't load, the custom button + redirect flow takes over.
const gsiFailed = ref(false)
const onGoogleCredential = async (idToken: string) => {
  error.value = ''
  oauthPending.value = 'google'
  const result = await authStore.googleLogin(idToken, takeOAuthOpts())
  if (result.ok) { proceedAfterLogin() }
  else { oauthPending.value = ''; error.value = oauthErrorMessage(result) }
}

// Desktop shell: sign in through the system browser rather than the webview. Embedded webviews
// expose no platform authenticator, so passkeys never show up, and Google blocks them anyway.
// Google redirects to this app's /oauth, which bounces the code back over sitk:// (see
// relayDesktopOAuth); the shell returns it here with the PKCE verifier for the server to exchange.
const handleDesktopGoogleLogin = async () => {
  const opts = takeOAuthOpts()
  oauthCancelled = false
  oauthPending.value = 'google'
  try {
    const auth = await invoke<{ code: string; codeVerifier: string; redirectUri: string }>(
      'start_google_oauth',
      { clientId: desktopGoogleClientId.value, redirectUri: window.location.origin + '/oauth' },
    )
    if (oauthCancelled) return
    const result = await authStore.googleCodeLogin(auth.code, auth.codeVerifier, auth.redirectUri, opts)
    if (result.ok) { proceedAfterLogin() }
    else { oauthPending.value = ''; error.value = oauthErrorMessage(result) }
  } catch (e: any) {
    if (oauthCancelled) return
    oauthPending.value = ''
    error.value = e?.message || String(e)
  }
}

// Only reached when GIS can't be used: the desktop shell, or a blocked gsi/client script.
const handleGoogleLogin = () => {
  error.value = ''
  if (tauri) {
    if (!desktopGoogleClientId.value) { error.value = t('auth.login.googleNotConfigured'); return }
    handleDesktopGoogleLogin()
    return
  }
  if (!GOOGLE_CLIENT_ID) { error.value = t('auth.login.googleNotConfigured'); return }

  const redirectUri = window.location.origin + '/oauth'
  const scope = 'openid email profile'
  const baseUrl = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=token id_token&scope=${encodeURIComponent(scope)}&nonce=${Date.now()}`

  // attempt auto-login first (prompt=none); account selection (prompt=select_account) is the retry
  const tryAutoUrl = baseUrl + '&prompt=none'

  // Redirect in the current window. The callback lands back on /oauth and onMounted reads the
  // id_token out of the hash — or retries with prompt=select_account when Google returns an error.
  window.location.href = tryAutoUrl
}

// Slack OAuth (OIDC, authorization code flow — token exchange on the server)
// Slack has no in-page equivalent of Google Identity Services, so the consent screen has to be
// visited: in the browser as a redirect in this window, on the desktop through the system browser.
// Slack's own client id is enough for both — unlike Google it has no separate desktop client type.
const handleDesktopSlackLogin = async () => {
  const opts = takeOAuthOpts()
  oauthCancelled = false
  oauthPending.value = 'slack'
  try {
    const auth = await invoke<{ code: string; redirectUri: string }>(
      'start_slack_oauth',
      { clientId: SLACK_CLIENT_ID, redirectUri: window.location.origin + '/oauth/slack' },
    )
    if (oauthCancelled) return
    const result = await authStore.slackLogin(auth.code, auth.redirectUri, opts)
    if (result.ok) { proceedAfterLogin() }
    else { oauthPending.value = ''; error.value = oauthErrorMessage(result) }
  } catch (e: any) {
    if (oauthCancelled) return
    oauthPending.value = ''
    error.value = e?.message || String(e)
  }
}

const handleSlackLogin = () => {
  error.value = ''
  if (!SLACK_CLIENT_ID) { error.value = t('auth.login.slackNotConfigured'); return }
  // The desktop window has no browser chrome, so a redirect there would leave no way back.
  if (tauri) { handleDesktopSlackLogin(); return }

  const state = Math.random().toString(36).slice(2) + Date.now().toString(36)
  sessionStorage.setItem(SLACK_STATE_KEY, state)
  const redirectUri = window.location.origin + '/oauth/slack'
  const scope = 'openid email profile'
  const url = `https://slack.com/openid/connect/authorize?response_type=code&client_id=${SLACK_CLIENT_ID}&scope=${encodeURIComponent(scope)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`

  // The callback lands back on /oauth/slack and onMounted exchanges the code there.
  window.location.href = url
}
</script>

<style scoped lang="scss">
.auth-page { position: relative; overflow: hidden; min-height: 100vh; display: flex; align-items: center; justify-content: center; background: radial-gradient(circle at top left, rgba(var(--primary-rgb), 0.18), transparent 30%), #050810; padding: var(--space-4); }
.auth-card { position: relative; z-index: 1; background: var(--neutral-0); border: 1px solid var(--neutral-100); border-radius: var(--radius-2xl); box-shadow: var(--shadow-lg); padding: var(--space-10) var(--space-8); width: 100%; max-width: 420px; }
.lang-select { position: absolute; top: var(--space-3); right: var(--space-3); display: flex; align-items: center; gap: 6px; height: 32px; box-sizing: border-box; padding: 0 8px 0 12px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0); color: var(--neutral-500); font-size: var(--text-xs); cursor: pointer; transition: all .1s; }
.lang-select:hover { border-color: var(--primary-400); color: var(--primary-500); background: var(--primary-50); }
.lang-select svg { flex-shrink: 0; }
.lang-select select { border: none; background: none; outline: none; font: inherit; color: inherit; cursor: pointer; padding: 0 14px 0 0; appearance: none; -webkit-appearance: none; background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' fill='none' stroke='%238490a5' stroke-width='2' viewBox='0 0 24 24'><polyline points='6,9 12,15 18,9'/></svg>"); background-repeat: no-repeat; background-position: right center; background-size: 12px; }
.auth-brand { text-align: center; margin-bottom: var(--space-8); }
.brand-logo { width: 56px; height: 56px; margin: 0 auto var(--space-4); display: block; }
.auth-brand h1 { font-family: var(--font-display); font-size: var(--text-2xl); font-weight: 700; color: var(--neutral-950); margin: 0 0 var(--space-2); }
.auth-brand p { font-size: var(--text-sm); color: var(--neutral-500); margin: 0; }
.auth-form { display: flex; flex-direction: column; gap: var(--space-4); }
.btn-spinner { display: inline-block; width: 14px; height: 14px; border: 2px solid rgba(255, 255, 255, 0.4); border-top-color: #fff; border-radius: 50%; animation: btn-spin 0.7s linear infinite; }
.btn-google .btn-spinner, .btn-slack .btn-spinner { border-color: var(--neutral-200); border-top-color: var(--neutral-500); }
@keyframes btn-spin { to { transform: rotate(360deg); } }
.api-down { display: flex; flex-direction: column; align-items: center; text-align: center; gap: var(--space-3); padding: var(--space-4) 0; }
.api-down-icon { color: var(--danger-base); }
.api-down-title { margin: 0; font-size: var(--text-md); font-weight: 600; color: var(--neutral-800); }
.api-down-hint { margin: 0; font-size: var(--text-sm); color: var(--neutral-500); line-height: 1.5; }
.api-down .btn { margin-top: var(--space-2); }
.form-group { display: flex; flex-direction: column; gap: var(--space-1); }
.form-group label { font-size: var(--text-xs); font-weight: 500; color: var(--neutral-600); }
.field { padding: 10px 14px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); font: inherit; font-size: var(--text-sm); color: var(--neutral-900); outline: none; transition: border-color .15s, box-shadow .15s; }
.field:focus { border-color: var(--primary-400); box-shadow: 0 0 0 3px var(--primary-50); }
.field::placeholder { color: var(--neutral-400); }
.email-group { position: relative; }
.email-list { position: absolute; top: 100%; left: 0; right: 0; z-index: 5; margin: var(--space-1) 0 0; padding: var(--space-1); list-style: none; background: var(--neutral-0); border: 1px solid var(--neutral-200); border-radius: var(--radius-md); box-shadow: var(--shadow-md); max-height: 190px; overflow-y: auto; }
.email-row { display: flex; align-items: center; border-radius: var(--radius-sm); }
.email-row.active { background: var(--primary-50); }
.email-pick { flex: 1; min-width: 0; padding: 8px 10px; border: none; background: none; font: inherit; font-size: var(--text-sm); color: var(--neutral-800); text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.email-forget { padding: 4px 8px; border: none; background: none; color: var(--neutral-400); font-size: var(--text-base); line-height: 1; cursor: pointer; border-radius: var(--radius-sm); }
.email-forget:hover { color: var(--danger-base); }
.error-msg { font-size: var(--text-xs); color: var(--danger-base); background: var(--danger-light); padding: var(--space-2) var(--space-3); border-radius: var(--radius-md); }
.auth-divider { display: flex; align-items: center; gap: var(--space-3); margin: var(--space-5) 0; color: var(--neutral-500); font-size: var(--text-xs); }
.auth-divider::before, .auth-divider::after { content: ''; flex: 1; height: 1px; background: var(--neutral-200); }
.btn-google { display: flex; align-items: center; justify-content: center; gap: var(--space-2); width: 100%; padding: 10px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0); color: var(--neutral-700); font: inherit; font-size: var(--text-sm); font-weight: 500; cursor: pointer; transition: all .15s; }
.btn-google:hover:not(:disabled) { border-color: var(--neutral-300); background: var(--neutral-25); box-shadow: var(--shadow-xs); }
.btn-google:disabled { opacity: 0.6; cursor: default; }
/* The way out of a browser round trip, kept quieter than the label it follows. */
.btn-cancel { margin-inline-start: auto; color: var(--neutral-500); font-size: var(--text-xs); text-decoration: underline; }
.btn-slack { display: flex; align-items: center; justify-content: center; gap: var(--space-2); width: 100%; padding: 10px; margin-top: var(--space-2); border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0); color: var(--neutral-700); font: inherit; font-size: var(--text-sm); font-weight: 500; cursor: pointer; transition: all .15s; }
.btn-slack:hover:not(:disabled) { border-color: var(--neutral-300); background: var(--neutral-25); box-shadow: var(--shadow-xs); }
.btn-slack:disabled { opacity: 0.6; cursor: default; }
.auth-footer { text-align: center; margin-top: var(--space-6); font-size: var(--text-sm); color: var(--neutral-500); }
.auth-hint { font-size: var(--text-xs); color: var(--neutral-500); }
.auth-link { color: var(--primary-500); font-weight: 500; }
.auth-link:hover { color: var(--primary-600); }
.auth-legal { margin-top: var(--space-4); font-size: var(--text-xs); }
.auth-legal-link { color: var(--neutral-500); }
.auth-legal-link:hover { color: var(--neutral-700); text-decoration: underline; }
.auth-legal-sep { margin: 0 var(--space-2); color: var(--neutral-300); }
.pwa-install-btn { display: flex; align-items: center; justify-content: center; gap: 6px; margin: var(--space-4) auto 0; padding: 8px 16px; border: 1px solid var(--neutral-200); border-radius: var(--radius-md); background: var(--neutral-0); color: var(--neutral-500); font: inherit; font-size: var(--text-sm); cursor: pointer; transition: all .1s; }
.pwa-install-btn:hover { border-color: var(--primary-400); color: var(--primary-500); background: var(--primary-50); }
</style>
