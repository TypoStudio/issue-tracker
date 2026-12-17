<template>
  <div class="policy-page" :class="{ 'in-shell': authStore.isLoggedIn }">
    <article class="policy-card">
      <header class="policy-head">
        <RouterLink v-if="!authStore.isLoggedIn" to="/" class="policy-brand">
          <svg class="policy-back" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
          <img src="/logo.svg" alt="Issue Tracker" class="brand-logo" />
          <span>Issue Tracker</span>
        </RouterLink>
        <h1 v-if="policy">{{ policy.title }}</h1>
      </header>

      <LoadingInline v-if="loading" block :label="$t('common.loadingDefault')" />
      <p v-else-if="failed" class="policy-error">{{ $t('auth.login.policyLoadFailed') }}</p>
      <div v-else-if="policy" class="markup-body" v-html="html"></div>
    </article>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { get } from '@/api/client'
import LoadingInline from '@/components/LoadingInline.vue'
import { useAuthStore } from '@/stores/authStore'
import { markdownToHtml, renderMarkup, sanitizeHtml } from '@/utils/jiraMarkup'

// /privacy and /term(s). The policies are editable docs in the system org's public policy project;
// this page renders that doc in place (or the server's built-in default text when there is none),
// so the URL stays /privacy, the active org does not change, and a signed-in user keeps the app
// shell around it (route meta shellWhenSignedIn). The i18n locale already follows the user's setting.
interface PolicyResponse {
  redirect?: { orgSlug: string; prefix: string; projectId: string; docId: string }
  title?: string
  markdown?: string
}

const route = useRoute()
const { locale } = useI18n()
const authStore = useAuthStore()

const loading = ref(true)
const failed = ref(false)
const policy = ref<{ title: string; html: string } | null>(null)
const html = computed(() => policy.value?.html || '')

async function load() {
  loading.value = true
  failed.value = false
  policy.value = null
  const kind = route.meta.policyKind === 'terms' ? 'terms' : 'privacy'
  const lang = locale.value === 'ko' ? 'ko' : 'en' // policies exist in ko and en; Japanese reads English
  try {
    const data = await get<PolicyResponse>(`/public/policy/${kind}?lang=${lang}`, { silent: true })
    if (data?.redirect) {
      const { orgSlug, prefix, docId } = data.redirect
      const doc = await get<{ title?: string; bodyHtml?: string; bodyFormat?: string }>(
        `/public/projects/${encodeURIComponent(prefix)}/docs/${encodeURIComponent(docId)}?org=${encodeURIComponent(orgSlug)}`,
        { silent: true },
      )
      const body = doc?.bodyHtml || ''
      policy.value = {
        title: doc?.title || '',
        html: doc?.bodyFormat === 'markdown' ? sanitizeHtml(markdownToHtml(body)) : renderMarkup(body),
      }
      return
    }
    policy.value = { title: data?.title || '', html: sanitizeHtml(markdownToHtml(data?.markdown || '')) }
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
}

watch(() => [route.meta.policyKind, locale.value], load, { immediate: true })
</script>

<style scoped>
.policy-page { height: 100vh; overflow-y: auto; background: var(--neutral-25); padding: var(--space-10) var(--space-4); }
.policy-card { max-width: 760px; margin: 0 auto; background: var(--neutral-0); border: 1px solid var(--neutral-100); border-radius: var(--radius-lg); box-shadow: var(--shadow-sm); padding: var(--space-10) var(--space-8); color: var(--neutral-800); line-height: 1.7; }
.policy-page.in-shell { height: 100%; background: transparent; padding: var(--space-6) var(--space-4); }
.policy-head { margin-bottom: var(--space-6); }
.policy-brand { display: inline-flex; align-items: center; gap: var(--space-2); color: var(--neutral-600); font-size: var(--text-sm); font-weight: 600; text-decoration: none; }
.brand-logo { width: 24px; height: 24px; }
.policy-back { flex-shrink: 0; transition: transform .15s; }
.policy-brand:hover { color: var(--primary-600); }
.policy-brand:hover .policy-back { transform: translateX(-2px); }
.policy-head h1 { margin: var(--space-4) 0 0; font-size: var(--text-2xl); color: var(--neutral-900); }
.in-shell .policy-head h1 { margin-top: 0; }
.policy-error { color: var(--neutral-500); }
</style>
