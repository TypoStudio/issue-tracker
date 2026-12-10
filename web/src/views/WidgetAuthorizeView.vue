<template>
  <div class="wa">
    <div class="wa-card">
      <LoadingInline v-if="loading" block :label="t('views.widgetAuthorize.loading')" />

      <template v-else-if="error">
        <h1 class="wa-title">{{ t('views.widgetAuthorize.deniedTitle') }}</h1>
        <p class="wa-desc">{{ error }}</p>
        <button type="button" class="wa-btn" @click="closeWindow">{{ t('views.widgetAuthorize.close') }}</button>
      </template>

      <template v-else-if="granted">
        <h1 class="wa-title">{{ t('views.widgetAuthorize.grantedTitle') }}</h1>
        <p class="wa-desc">{{ t('views.widgetAuthorize.grantedDesc') }}</p>
      </template>

      <template v-else>
        <h1 class="wa-title">{{ t('views.widgetAuthorize.title') }}</h1>
        <!-- Everything shown here was confirmed by the server against the widget key; nothing is
             taken from the requesting page. -->
        <dl class="wa-facts">
          <div><dt>{{ t('views.widgetAuthorize.site') }}</dt><dd>{{ origin }}</dd></div>
          <div><dt>{{ t('views.widgetAuthorize.org') }}</dt><dd>{{ config?.orgName || '—' }}</dd></div>
          <div><dt>{{ t('views.widgetAuthorize.project') }}</dt><dd>{{ config?.projectName || '—' }}</dd></div>
          <div><dt>{{ t('views.widgetAuthorize.scopes') }}</dt><dd>{{ t('views.widgetAuthorize.scopesValue') }}</dd></div>
          <div><dt>{{ t('views.widgetAuthorize.expiry') }}</dt><dd>{{ t('views.widgetAuthorize.expiryValue') }}</dd></div>
        </dl>
        <p class="wa-note">{{ t('views.widgetAuthorize.note') }}</p>
        <div class="wa-actions">
          <button type="button" class="wa-btn" @click="closeWindow">{{ t('views.widgetAuthorize.cancel') }}</button>
          <button type="button" class="wa-btn wa-btn-primary" :disabled="submitting" @click="approve">
            {{ t('views.widgetAuthorize.approve') }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
// The widget's consent screen. It runs on the tracker origin in a popup, where the user's normal
// session lives, and is the only place a widget token is minted.
//
// The safety property is the origin check: the server refuses to mint anything for a site that is
// not on the integration's allowlist, so a page that opens this popup uninvited gets a refusal
// screen rather than a token.
import { onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { get, post } from '@/api/client'
import LoadingInline from '@/components/LoadingInline.vue'

interface WidgetConfig {
  orgId: string
  orgName: string | null
  projectName: string | null
  originAllowed: boolean
}
interface WidgetSession {
  token: string
  orgId: string
  expiresAt: string
}

const route = useRoute()
const { t } = useI18n()

const key = String(route.query.key || '')
const origin = String(route.query.origin || '')
const loading = ref(true)
const submitting = ref(false)
const granted = ref(false)
const error = ref('')
const config = ref<WidgetConfig | null>(null)

function closeWindow() {
  window.close()
}

onMounted(async () => {
  try {
    if (!key || !origin) throw new Error(t('views.widgetAuthorize.badRequest'))
    const data = await get<WidgetConfig>(`/widget/config?key=${encodeURIComponent(key)}&origin=${encodeURIComponent(origin)}`)
    config.value = data
    if (!data.originAllowed) error.value = t('views.widgetAuthorize.originNotAllowed', { origin })
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('views.widgetAuthorize.badRequest')
  } finally {
    loading.value = false
  }
})

async function approve() {
  submitting.value = true
  try {
    const session = await post<WidgetSession>('/widget/session', { key, origin })
    granted.value = true
    // The opener is the panel iframe; the token goes only to the tracker origin it runs on.
    window.opener?.postMessage({ it: 1, type: 'widget-session', payload: session }, window.location.origin)
    setTimeout(closeWindow, 400)
  } catch (e) {
    error.value = e instanceof Error ? e.message : t('views.widgetAuthorize.failed')
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped lang="scss">
.wa {
  display: flex; align-items: center; justify-content: center;
  min-height: 100vh; padding: var(--space-4);
  background: var(--neutral-50);
}
.wa-card {
  width: 100%; max-width: 420px;
  display: flex; flex-direction: column; gap: var(--space-3);
  padding: var(--space-6);
  background: var(--neutral-0); border: 1px solid var(--neutral-200);
  border-radius: var(--radius-lg); box-shadow: var(--shadow-sm);
}
.wa-title { margin: 0; font-size: var(--text-lg); font-weight: 600; }
.wa-desc { margin: 0; color: var(--neutral-600); }
.wa-note { margin: 0; color: var(--neutral-500); font-size: var(--text-xs); }
.wa-facts {
  margin: 0; display: flex; flex-direction: column; gap: var(--space-2);
  > div { display: flex; gap: var(--space-3); }
  dt { min-width: 88px; color: var(--neutral-500); font-size: var(--text-sm); }
  dd { margin: 0; word-break: break-all; }
}
.wa-actions { display: flex; justify-content: flex-end; gap: var(--space-2); }
.wa-btn {
  padding: var(--space-2) var(--space-4); border-radius: var(--radius-md);
  border: 1px solid var(--neutral-300); background: var(--neutral-0); color: inherit;
  font: inherit; cursor: pointer;
  &:disabled { opacity: .6; cursor: default; }
}
.wa-btn-primary { background: var(--primary-500); border-color: var(--primary-500); color: var(--neutral-0); }
</style>
