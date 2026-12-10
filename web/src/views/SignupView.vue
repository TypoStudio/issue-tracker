<template>
  <div class="auth-page">
    <StarfieldBackground />
    <!-- Following an invite link while signed in: "join this org" mode instead of creating an account -->
    <div v-if="joinMode" class="auth-card">
      <div class="auth-brand">
        <img src="/logo.svg" alt="Issue Tracker" class="brand-logo" />
        <h1>{{ $t('auth.signup.joinTitle') }}</h1>
        <div class="join-org">
          <span class="join-org-label">{{ $t('auth.signup.orgLabel') }}</span>
          <span class="join-org-name">{{ joinOrgName || joinSlug }}</span>
          <code class="join-org-slug">{{ joinSlug }}</code>
        </div>
        <p>{{ alreadyMember ? $t('auth.signup.joinAlready') : $t('auth.signup.joinTagline') }}</p>
      </div>
      <!-- Already a member: go to the org (per the landing-screen setting) instead of the join form. -->
      <div v-if="alreadyMember" class="auth-form">
        <button type="button" class="btn btn-lg btn-primary" @click="goToOrg">{{ $t('auth.signup.joinGoToOrg') }}</button>
      </div>
      <form v-else @submit.prevent="handleJoin" class="auth-form">
        <div class="form-group">
          <label>{{ $t('auth.signup.name') }}</label>
          <input v-model="joinName" type="text" required :placeholder="$t('auth.signup.namePlaceholder')" class="field" />
        </div>
        <div v-if="error" class="error-msg">{{ error }}</div>
        <button type="submit" class="btn btn-lg btn-primary" :disabled="joining">
          {{ joining ? $t('auth.signup.joining') : $t('auth.signup.joinSubmit') }}
        </button>
      </form>
      <div class="auth-footer">
        <RouterLink to="/" class="auth-link">{{ $t('auth.signup.joinCancel') }}</RouterLink>
      </div>
    </div>

    <div v-else class="auth-card">
      <div class="auth-brand">
        <img src="/logo.svg" alt="Issue Tracker" class="brand-logo" />
        <h1>{{ needsSetup ? $t('auth.signup.setupTitle') : $t('auth.signup.title') }}</h1>
        <!-- Invited, or a single/default org: show which org you're signing up to -->
        <div v-if="targetOrgName" class="join-org">
          <span class="join-org-label">{{ $t('auth.signup.orgLabel') }}</span>
          <span class="join-org-name">{{ targetOrgName }}</span>
          <code v-if="targetOrgSlug" class="join-org-slug">{{ targetOrgSlug }}</code>
        </div>
        <p>{{ needsSetup ? $t('auth.signup.setupTagline') : $t('auth.signup.tagline') }}</p>
      </div>

      <!-- Signup requires an invite (multiple orgs + a missing or invalid invite token) -->
      <div v-if="signupBlocked">
        <div class="error-msg">{{ inviteError || $t('auth.signup.inviteRequired') }}</div>
        <div class="auth-footer">
          {{ $t('auth.signup.hasAccount') }} <a href="#" class="auth-link" @click.prevent="goLoginThenReturn">{{ $t('auth.signup.loginLink') }}</a>
        </div>
      </div>

      <template v-else>
      <form @submit.prevent="handleSignup" class="auth-form">
        <template v-if="needsSetup">
          <div class="form-group">
            <label>{{ $t('auth.signup.orgName') }}</label>
            <input v-model="orgName" type="text" required :placeholder="$t('auth.signup.orgNamePlaceholder')" class="field" />
          </div>
          <div class="form-group">
            <label>{{ $t('auth.signup.orgSlug') }}</label>
            <input v-model="orgSlug" type="text" :placeholder="$t('auth.signup.orgSlugPlaceholder')" class="field" />
          </div>
        </template>
        <div class="form-group">
          <label>{{ $t('auth.signup.name') }}</label>
          <input v-model="name" type="text" required :placeholder="$t('auth.signup.namePlaceholder')" class="field" />
        </div>
        <div class="form-group">
          <label>{{ $t('auth.signup.email') }}</label>
          <input v-model="email" type="email" required :readonly="emailLocked" placeholder="email@example.com" class="field" />
        </div>
        <div class="form-group">
          <label>{{ $t('auth.signup.password') }}</label>
          <input v-model="password" type="password" required minlength="8" :placeholder="$t('auth.password.rule')" class="field" />
        </div>
        <div class="form-group">
          <label>{{ $t('auth.signup.passwordConfirm') }}</label>
          <input v-model="passwordConfirm" type="password" required :placeholder="$t('auth.signup.passwordConfirmPlaceholder')" class="field" />
        </div>
        <div v-if="error" class="error-msg">{{ error }}</div>
        <button type="submit" class="btn btn-lg btn-primary">{{ $t('auth.signup.submit') }}</button>
      </form>

      <template v-if="(GOOGLE_CLIENT_ID || SLACK_CLIENT_ID) && !needsSetup">
        <div class="auth-divider"><span>{{ $t('auth.login.or') }}</span></div>

        <button v-if="GOOGLE_CLIENT_ID" type="button" class="btn-google" @click="goOAuth('google')">
          <svg viewBox="0 0 24 24" width="18" height="18">
            <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
            <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
            <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
            <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
          </svg>
          {{ $t('auth.signup.googleSignup') }}
        </button>

        <button v-if="SLACK_CLIENT_ID" type="button" class="btn-slack" @click="goOAuth('slack')">
          <svg viewBox="0 0 24 24" width="18" height="18">
            <path d="M5.042 15.165a2.528 2.528 0 01-2.52 2.523A2.528 2.528 0 010 15.165a2.527 2.527 0 012.522-2.52h2.52v2.52zM6.313 15.165a2.527 2.527 0 012.521-2.52 2.527 2.527 0 012.521 2.52v6.313A2.528 2.528 0 018.834 24a2.528 2.528 0 01-2.521-2.522v-6.313z" fill="#E01E5A"/>
            <path d="M8.834 5.042a2.528 2.528 0 01-2.521-2.52A2.528 2.528 0 018.834 0a2.528 2.528 0 012.521 2.522v2.52H8.834zM8.834 6.313a2.528 2.528 0 012.521 2.521 2.528 2.528 0 01-2.521 2.521H2.522A2.528 2.528 0 010 8.834a2.528 2.528 0 012.522-2.521h6.312z" fill="#36C5F0"/>
            <path d="M18.956 8.834a2.528 2.528 0 012.522-2.521A2.528 2.528 0 0124 8.834a2.528 2.528 0 01-2.522 2.521h-2.522V8.834zM17.688 8.834a2.528 2.528 0 01-2.523 2.521 2.527 2.527 0 01-2.52-2.521V2.522A2.527 2.527 0 0115.165 0a2.528 2.528 0 012.523 2.522v6.312z" fill="#2EB67D"/>
            <path d="M15.165 18.956a2.528 2.528 0 012.523 2.522A2.528 2.528 0 0115.165 24a2.527 2.527 0 01-2.52-2.522v-2.522h2.52zM15.165 17.688a2.527 2.527 0 01-2.52-2.523 2.526 2.526 0 012.52-2.52h6.313A2.527 2.527 0 0124 15.165a2.528 2.528 0 01-2.522 2.523h-6.313z" fill="#ECB22E"/>
          </svg>
          {{ $t('auth.signup.slackSignup') }}
        </button>
      </template>

      <div class="auth-footer">
        {{ $t('auth.signup.hasAccount') }} <a href="#" class="auth-link" @click.prevent="goLoginThenReturn">{{ $t('auth.signup.loginLink') }}</a>
      </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRouter, useRoute, RouterLink } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { useDialog } from '@/stores/dialogStore'
import { isStrongPassword } from '@/utils/password'
import { runtimeSetting } from '@/utils/runtimeConfig'
import { get, post } from '@/api/client'
import { resetInitialNav } from '@/router'
import StarfieldBackground from '@/components/StarfieldBackground.vue'
import { writeScoped } from '@/utils/windowSession'

const { t } = useI18n()
const dialog = useDialog()
const authStore = useAuthStore()
const orgStore = useOrgStore()
const router = useRouter()
const route = useRoute()
const name = ref('')
const email = ref('')
const password = ref('')
const passwordConfirm = ref('')
const error = ref('')
// Fresh-install setup: first registrant must provide organization info.
const needsSetup = ref(false)
const orgName = ref('')
const orgSlug = ref('')

// Signup policy and invite-token state.
const inviteToken = ref('')
const inviteValid = ref(false)
const inviteOrgName = ref('')
const inviteOrgSlug = ref('')
const inviteEmailBound = ref(false)
const inviteError = ref('')
const openSignup = ref(false)
const defaultOrgName = ref('')
const defaultOrgSlug = ref('')

// The org being joined (for display) — hidden during setup, where the user types it in.
const targetOrgName = computed(() => needsSetup.value ? '' : (inviteValid.value ? inviteOrgName.value : (openSignup.value ? defaultOrgName.value : '')))
const targetOrgSlug = computed(() => needsSetup.value ? '' : (inviteValid.value ? inviteOrgSlug.value : (openSignup.value ? defaultOrgSlug.value : '')))
// When the invite specifies an email, it can't be changed.
const emailLocked = computed(() => inviteValid.value && inviteEmailBound.value)
// No invite token, not open signup, and not setup → signup is blocked.
const signupBlocked = computed(() => !needsSetup.value && !inviteValid.value && !openSignup.value)

// "Join this org" mode, entered by following an invite link (/<slug>/signup) while signed in.
const joinMode = ref(false)
const joinSlug = ref('')
const joinOrgName = ref('')
const joinName = ref('')
const joining = ref(false)
// Whether you're already a member — if so, show a "go to org" button instead of the join form.
const alreadyMember = ref(false)

onMounted(async () => {
  // If unauthenticated, try restoring the token before settling on a state (never sign out).
  if (!authStore.isLoggedIn) { try { await authStore.load() } catch { /* ignore */ } }
  // Extract the invite slug — the path (/<slug>/signup) wins, with ?org= kept for compatibility.
  const slug = route.params.slug ? String(route.params.slug) : (route.query.org ? String(route.query.org) : '')
  inviteToken.value = route.query.invite ? String(route.query.invite) : ''

  if (authStore.isLoggedIn && slug) {
    // Signed in + an invite slug → join mode (skip the new-account form and the setup check).
    joinMode.value = true
    joinSlug.value = slug
    joinName.value = authStore.currentUser?.name || ''
    // Look up the invited org's display name and canonical slug (best-effort).
    try {
      const org = await get<{ name?: string; slug?: string }>(`/orgs/by-slug/${encodeURIComponent(slug)}`)
      if (org?.name) joinOrgName.value = org.name
      if (org?.slug) joinSlug.value = org.slug
    } catch { /* display only, so a failure is fine */ }
    // If already a member, show "go to org" instead of joining (which would overwrite the name).
    try { if (!orgStore.memberships.length) await orgStore.fetchMemberships() } catch { /* ignore */ }
    alreadyMember.value = !!orgStore.resolveSlug(joinSlug.value)
    return
  }

  // Signup policy: needsSetup (first user) / openSignup (single, default org) / defaultOrg.
  const policy = await authStore.fetchSignupPolicy()
  needsSetup.value = policy.needsSetup
  openSignup.value = policy.openSignup
  if (policy.defaultOrg) { defaultOrgName.value = policy.defaultOrg.name; defaultOrgSlug.value = policy.defaultOrg.slug }

  if (needsSetup.value) { if (slug) orgSlug.value = slug; return }

  // Validate the invite token and prefill from it (org name, slug, bound email).
  if (inviteToken.value) {
    const info = await authStore.fetchInvite(inviteToken.value)
    if (info) {
      inviteValid.value = true
      inviteOrgName.value = info.orgName || info.orgSlug
      inviteOrgSlug.value = info.orgSlug
      if (info.email) { email.value = info.email; inviteEmailBound.value = true }
    } else {
      inviteError.value = t('auth.signup.inviteInvalid')
    }
  }
})

// From the signed-out signup page: log in, then come back to this invite page.
const goLoginThenReturn = () => {
  if (route.fullPath && route.fullPath !== '/') {
    writeScoped('it-return-to', route.fullPath)
  }
  router.push('/login')
}

// Join the current account to the org identified by the invite slug (no sign-out involved).
const handleJoin = async () => {
  if (joining.value) return
  error.value = ''
  joining.value = true
  try {
    await post(`/orgs/by-slug/${encodeURIComponent(joinSlug.value)}/join`, {
      ...(joinName.value.trim() ? { name: joinName.value.trim() } : {}),
      ...(inviteToken.value ? { inviteToken: inviteToken.value } : {}),
    })
    // Refresh memberships, then switch to that org.
    await orgStore.fetchMemberships()
    orgStore.setActiveSlug(joinSlug.value)
    dialog.alert({ message: t('auth.signup.joinComplete', { name: joinOrgName.value || joinSlug.value }) })
    router.push(`/${joinSlug.value}`)
  } catch (e: any) {
    error.value = e?.message || t('auth.signup.joinFailed')
  } finally {
    joining.value = false
  }
}

// Switch to the org you're already a member of, then navigate per the landing-screen setting
// (reusing the post-login landing logic).
const goToOrg = () => {
  orgStore.setActiveSlug(joinSlug.value)
  resetInitialNav()
  router.push({ name: 'dashboard', params: { orgSlug: joinSlug.value } })
}

const GOOGLE_CLIENT_ID = runtimeSetting('googleClientId', import.meta.env.VITE_GOOGLE_CLIENT_ID)
const SLACK_CLIENT_ID = runtimeSetting('slackClientId', import.meta.env.VITE_SLACK_CLIENT_ID)

const handleSignup = async () => {
  error.value = ''
  if (password.value !== passwordConfirm.value) { error.value = t('auth.signup.passwordMismatch'); return }
  if (!isStrongPassword(password.value)) { error.value = t('auth.password.rule'); return }
  if (needsSetup.value && !orgName.value.trim()) { error.value = t('auth.signup.orgNameRequired'); return }
  // For non-setup signups the backend derives the owning org from the invite token and policy — no
  // slug is sent.
  const result = await authStore.signup(
    name.value, email.value, password.value,
    needsSetup.value ? { orgName: orgName.value.trim(), orgSlug: orgSlug.value.trim() } : undefined,
    inviteToken.value || undefined,
  )
  if (result.ok) {
    dialog.alert({ message: t(needsSetup.value ? 'auth.signup.setupComplete' : 'auth.signup.complete') })
    router.push('/login')
  } else { error.value = result.error! }
}

// OAuth callback goes to /login (or /oauth, /oauth/slack) and is handled by LoginView.
// Stash the signup intent and invite token in sessionStorage so the callback (LoginView) handles it
// as a signup.
const goOAuth = (provider: 'google' | 'slack') => {
  sessionStorage.setItem('signup-oauth-intent', JSON.stringify({ invite: inviteToken.value || '' }))
  if (provider === 'google') {
    if (!GOOGLE_CLIENT_ID) return
    const redirectUri = window.location.origin + '/oauth'
    const scope = 'openid email profile'
    const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=token id_token&scope=${encodeURIComponent(scope)}&nonce=${Date.now()}&prompt=select_account`
    window.location.href = url
  } else {
    if (!SLACK_CLIENT_ID) return
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36)
    sessionStorage.setItem('slack-oauth-state', state)
    const redirectUri = window.location.origin + '/oauth/slack'
    const scope = 'openid email profile'
    const url = `https://slack.com/openid/connect/authorize?response_type=code&client_id=${SLACK_CLIENT_ID}&scope=${encodeURIComponent(scope)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}`
    window.location.href = url
  }
}
</script>

<style scoped lang="scss">
.auth-page {
  position: relative;
  overflow: hidden;
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at top left, rgba(var(--primary-rgb), 0.18), transparent 30%),
              #050810;
  padding: var(--space-4);
}

.auth-card {
  position: relative;
  z-index: 1;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-2xl);
  box-shadow: var(--shadow-lg);
  padding: var(--space-10) var(--space-8);
  width: 100%;
  max-width: 420px;
}

.auth-brand {
  text-align: center;
  margin-bottom: var(--space-8);

  h1 {
    font-family: var(--font-display);
    font-size: var(--text-2xl);
    font-weight: 700;
    color: var(--neutral-950);
    margin: 0 0 var(--space-2);
  }
  p { font-size: var(--text-sm); color: var(--neutral-500); margin: 0; }
}

.brand-logo { width: 56px; height: 56px; margin: 0 auto var(--space-4); display: block; }

.join-org {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--space-1);
  margin: 0 auto var(--space-4);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-lg);

  .join-org-label {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--neutral-500);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .join-org-name { font-size: var(--text-lg); font-weight: 700; color: var(--neutral-900); }
  .join-org-slug { font-family: var(--font-mono); font-size: var(--text-sm); color: var(--neutral-500); }
}

.auth-form { display: flex; flex-direction: column; gap: var(--space-4); }

.form-group {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);

  label { font-size: var(--text-xs); font-weight: 500; color: var(--neutral-600); }
}

.field {
  padding: 10px 14px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-900);
  outline: none;
  transition: border-color .15s, box-shadow .15s;

  &:focus {
    border-color: var(--primary-400);
    box-shadow: 0 0 0 3px var(--primary-50);
  }
  &::placeholder { color: var(--neutral-400); }
}

.error-msg {
  font-size: var(--text-xs);
  color: var(--danger-base);
  background: var(--danger-light);
  padding: var(--space-2) var(--space-3);
  border-radius: var(--radius-md);
}

.auth-divider {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin: var(--space-5) 0;
  color: var(--neutral-500);
  font-size: var(--text-xs);

  &::before, &::after {
    content: '';
    flex: 1;
    height: 1px;
    background: var(--neutral-200);
  }
}

.btn-google, .btn-slack {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--space-2);
  width: 100%;
  padding: 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-700);
  font: inherit;
  font-size: var(--text-sm);
  font-weight: 500;
  cursor: pointer;
  transition: all .15s;

  &:hover {
    border-color: var(--neutral-300);
    background: var(--neutral-25);
    box-shadow: var(--shadow-xs);
  }
}
.btn-slack { margin-top: var(--space-2); }

.auth-footer {
  text-align: center;
  margin-top: var(--space-6);
  font-size: var(--text-sm);
  color: var(--neutral-500);
}

.auth-link {
  color: var(--primary-500);
  font-weight: 500;

  &:hover { color: var(--primary-600); }
}
</style>
