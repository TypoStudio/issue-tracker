<template>
  <div class="mail-wrap">
    <div class="settings-cols">
      <div class="settings-col">
        <!-- Global mail transport settings — platform admins only -->
        <section v-if="authStore.isPlatformAdmin" class="card" :class="{ 'sec-collapsed': isSecCollapsed('transport') }">
          <h2 class="card-title sec-head sec-toggle" @click="toggleSec('transport')">
            <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="navIcon('settings')"></svg>
            {{ t('views.emailTemplates.transport.title') }}
          <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          <p class="card-desc">{{ t('views.emailTemplates.transport.desc') }}</p>
          <div class="transport-form">
            <label class="tf-row">
              <span class="tf-label">{{ t('views.emailTemplates.transport.method') }}</span>
              <select v-model="mailCfg.transport" class="tf-input">
                <option value="">{{ t('views.emailTemplates.transport.useEnv') }}</option>
                <option value="ses">AWS SES</option>
                <option value="smtp">SMTP</option>
              </select>
            </label>
            <label class="tf-row">
              <span class="tf-label">{{ t('views.emailTemplates.transport.from') }}</span>
              <input v-model="mailCfg.mailFrom" class="tf-input" placeholder="Issue Tracker <no-reply@example.com>" />
            </label>
            <template v-if="mailCfg.transport === 'smtp'">
              <label class="tf-row">
                <span class="tf-label">{{ t('views.emailTemplates.transport.host') }}</span>
                <input v-model="mailCfg.smtpHost" class="tf-input" placeholder="smtp.example.com" />
              </label>
              <label class="tf-row">
                <span class="tf-label">{{ t('views.emailTemplates.transport.port') }}</span>
                <input v-model.number="mailCfg.smtpPort" type="number" class="tf-input" placeholder="587" />
              </label>
              <label class="tf-row tf-row-inline">
                <input v-model="mailCfg.smtpSecure" type="checkbox" />
                <span>{{ t('views.emailTemplates.transport.secure') }}</span>
              </label>
              <label class="tf-row">
                <span class="tf-label">{{ t('views.emailTemplates.transport.user') }}</span>
                <input v-model="mailCfg.smtpUser" class="tf-input" autocomplete="off" />
              </label>
              <label class="tf-row">
                <span class="tf-label">{{ t('views.emailTemplates.transport.pass') }}</span>
                <input v-model="mailCfg.smtpPass" type="password" class="tf-input" autocomplete="new-password" :placeholder="mailCfg.hasSmtpPass ? t('views.emailTemplates.transport.passSet') : ''" />
              </label>
              <p class="tf-hint">{{ t('views.emailTemplates.transport.passHint') }}</p>
            </template>
          </div>
          <!-- Save sits in a right-aligned action bar at the bottom of the card, as on the other
               settings screens (org and Git settings). -->
          <div class="form-actions">
            <button type="button" class="btn btn-primary" :disabled="savingMail" @click="saveMailConfig">
              <span v-if="savingMail" class="btn-spin"></span>
              {{ t('common.save') }}
            </button>
          </div>
        </section>

        <section class="card" :class="{ 'sec-collapsed': isSecCollapsed('templates') }">
          <header class="card-head sec-head">
            <h2 class="card-title sec-toggle" @click="toggleSec('templates')">
              <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('file-text')"></svg>
              {{ t('views.emailTemplates.title') }}
              <span class="card-count">{{ items.length }}</span>
            <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
            <div class="head-actions">
              <button v-if="canEdit" type="button" class="btn btn-outline seed-btn" :disabled="seeding" @click="seedDefaults">
                <span v-if="seeding" class="btn-spin"></span>
                {{ t('views.emailTemplates.seed') }}
              </button>
            </div>
          </header>
          <p class="card-desc">{{ canEdit ? t('views.emailTemplates.subtitle') : t('views.emailTemplates.readOnlyNote') }}</p>

          <LoadingInline v-if="loading" block :label="t('common.loadingDefault')" />

          <div v-else class="tpl-list">
            <template v-for="cat in categories">
              <div v-if="itemsByCategory(cat.key).length" :key="cat.key" class="tpl-group">
                <div class="tpl-group-title">{{ categoryLabel(cat) }}</div>
                <div v-for="it in itemsByCategory(cat.key)" :key="it.key" class="tpl-item" :class="{ off: !it.enabled }">
                  <!-- Send on/off — per template, independent of language -->
                  <label class="tpl-switch" :title="t('views.emailTemplates.sendToggle')" @click.stop>
                    <input
                      type="checkbox"
                      :checked="it.enabled"
                      :disabled="!canEdit || toggling === it.key"
                      @change="onToggle(it, $event)"
                    />
                    <span class="tpl-switch-track"></span>
                  </label>
                  <button type="button" class="tpl-item-open" @click="openEditor(it.key)">
                    <span class="tpl-item-main" :title="it.key">
                      <span class="tpl-item-name">{{ templateName(it.key) }}</span>
                      <span class="tpl-item-recipient">{{ recipientDesc(it.key, it.recipient) }}</span>
                    </span>
                    <span class="tpl-item-badges">
                      <span class="chip channel">{{ it.channel }}</span>
                      <span v-if="aggOverride(it.key)" class="chip override">{{ t('views.emailTemplates.overridden') }}</span>
                      <span v-if="!it.enabled" class="chip off">{{ t('views.emailTemplates.disabled') }}</span>
                      <svg class="tpl-item-chevron" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="16" height="16" v-html="actionIcon('chevron-right')"></svg>
                    </span>
                  </button>
                </div>
              </div>
            </template>
            <p v-if="!items.length" class="ui-empty empty">{{ t('views.emailTemplates.empty') }}</p>
          </div>
        </section>
      </div>

      <div class="settings-col">
        <!-- Test mail send — results only accumulate on screen, nothing is persisted -->
        <section v-if="canEdit" class="card" :class="{ 'sec-collapsed': isSecCollapsed('test') }">
          <header class="card-head sec-head">
            <h2 class="card-title sec-toggle" @click="toggleSec('test')">
              <svg class="card-title-icon" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" v-html="actionIcon('send')"></svg>
              {{ t('views.emailTemplates.test.title') }}
            <svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
          </header>
          <p class="card-desc">{{ t('views.emailTemplates.test.desc') }}</p>

          <div class="test-form">
            <label class="test-field">
              <span class="test-label">{{ t('views.emailTemplates.test.template') }}</span>
              <select v-model="testKey" class="test-input">
                <option v-for="it in items" :key="it.key" :value="it.key">{{ templateName(it.key) }}</option>
              </select>
            </label>
            <label class="test-field test-field-lang">
              <span class="test-label">{{ t('views.emailTemplates.test.lang') }}</span>
              <select v-model="testLang" class="test-input">
                <option v-for="l in langs" :key="l" :value="l">{{ t('views.emailTemplates.lang.' + l, l) }}</option>
              </select>
            </label>
            <label class="test-field test-field-to">
              <span class="test-label">{{ t('views.emailTemplates.test.to') }}</span>
              <input
                v-model="testTo"
                type="email"
                class="test-input"
                placeholder="name@example.com"
                @keyup.enter="sendTest"
              />
            </label>
            <button type="button" class="btn btn-primary test-send" :disabled="!canSendTest || sendingTest" @click="sendTest">
              <span v-if="sendingTest" class="btn-spin"></span>
              {{ sendingTest ? t('views.emailTemplates.test.sending') : t('views.emailTemplates.test.send') }}
            </button>
          </div>

          <div class="test-log">
            <div class="test-log-title">{{ t('views.emailTemplates.test.logTitle') }}</div>
            <p v-if="!testLog.length" class="ui-empty empty">{{ t('views.emailTemplates.test.logEmpty') }}</p>
            <ul v-else class="test-log-list">
              <li v-for="(entry, i) in testLog" :key="i" class="test-log-item">
                <span class="test-log-status" :class="entry.status">
                  {{ entry.status === 'sent' ? t('views.emailTemplates.test.sent') : entry.status === 'dev' ? t('views.emailTemplates.test.devFallback') : t('views.emailTemplates.test.failed') }}
                </span>
                <span class="test-log-main">
                  <span class="test-log-line"><b>{{ entry.key }}</b> · {{ entry.lang }} → {{ entry.to }}</span>
                  <span class="test-log-sub">
                    {{ entry.at }}
                    <template v-if="entry.transport"> · {{ entry.transport }}</template>
                    <template v-if="entry.error"> · {{ entry.error }}</template>
                  </span>
                  <span v-if="entry.subject" class="test-log-subject">{{ entry.subject }}</span>
                </span>
              </li>
            </ul>
          </div>
        </section>
      </div>
    </div>

    <EmailTemplateEditModal
      v-if="editingMeta"
      :meta="editingMeta"
      :langs="langs"
      :initial="editingInitial"
      :initial-override="editingOverride"
      :can-edit="canEdit"
      @close="editingKey = ''"
      @saved="reloadKeepOpen"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { get, post, put } from '@/api/client'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { useDialog } from '@/stores/dialogStore'
import { actionIcon, navIcon } from '@/utils/uiIcons'
import LoadingInline from '@/components/LoadingInline.vue'
import EmailTemplateEditModal from '@/components/EmailTemplateEditModal.vue'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('email-template-collapsed')

interface TemplateCategory { key: string; labelKo: string; labelEn: string }
interface TemplateItem {
  key: string
  category: string
  channel: string
  recipient: string
  vars: string[]
  lang: string
  subject: string
  html: string
  text: string
  enabled: boolean
  source: string
  hasOrgOverride: boolean
}
interface TemplateResponse {
  categories: TemplateCategory[]
  langs: string[]
  defaultLang: string
  items: TemplateItem[]
}

const { t, locale } = useI18n()
const authStore = useAuthStore()
const orgStore = useOrgStore()
const dialog = useDialog()

// Mail template settings are editable by platform admins and org owners only.
const canEdit = computed(() => authStore.isPlatformAdmin || orgStore.isOrgAdmin)

const loading = ref(false)
const categories = ref<TemplateCategory[]>([])
const langs = ref<string[]>(['ko', 'en'])
const defaultLang = ref<string>('ko')

// Global mail transport settings (platform_admin only). The password never comes back in the
// response, so its input always starts empty.
const mailCfg = ref<{ transport: string; smtpHost: string; smtpPort: number; smtpSecure: boolean; smtpUser: string; smtpPass: string; mailFrom: string; hasSmtpPass: boolean }>({
  transport: '', smtpHost: '', smtpPort: 587, smtpSecure: false, smtpUser: '', smtpPass: '', mailFrom: '', hasSmtpPass: false,
})
const savingMail = ref(false)
const applyMailCfg = (d: any) => {
  mailCfg.value = {
    transport: d?.transport || '', smtpHost: d?.smtpHost || '', smtpPort: d?.smtpPort || 587,
    smtpSecure: d?.smtpSecure === true, smtpUser: d?.smtpUser || '', smtpPass: '',
    mailFrom: d?.mailFrom || '', hasSmtpPass: d?.hasSmtpPass === true,
  }
}
const loadMailConfig = async () => {
  try { applyMailCfg(await get<any>('/manage/config/mail-transport')) } catch { /* ignore */ }
}
const saveMailConfig = async () => {
  savingMail.value = true
  try {
    const d = await put<any>('/manage/config/mail-transport', {
      transport: mailCfg.value.transport,
      smtpHost: mailCfg.value.smtpHost,
      smtpPort: mailCfg.value.smtpPort,
      smtpSecure: mailCfg.value.smtpSecure,
      smtpUser: mailCfg.value.smtpUser,
      smtpPass: mailCfg.value.smtpPass,
      mailFrom: mailCfg.value.mailFrom,
    })
    applyMailCfg(d)
  } finally { savingMail.value = false }
}
// A language-agnostic list (metadata) plus per-language body maps.
const items = ref<TemplateItem[]>([])
const catalogByLang = ref<Record<string, TemplateItem[]>>({})
const seeding = ref(false)

const editingKey = ref<string>('')

const itemsByCategory = (catKey: string) => items.value.filter(i => i.category === catKey)
const categoryLabel = (cat: TemplateCategory) => (String(locale.value).startsWith('ko') ? cat.labelKo : cat.labelEn) || cat.key
// Template keys (issue.assigned, …) have their dots replaced with _ to avoid colliding with i18n
// path segments. Missing entries fall back to the key or the original text.
const templateName = (key: string) => t('views.emailTemplates.names.' + key.replace(/\./g, '_'), key)
const recipientDesc = (key: string, fallback: string) => t('views.emailTemplates.recipients.' + key.replace(/\./g, '_'), fallback)

const langItem = (lang: string, key: string) => (catalogByLang.value[lang] || []).find(i => i.key === key) || null
// The override badge is language-agnostic: it shows if any single language has a body override.
const aggOverride = (key: string) => langs.value.some(l => langItem(l, key)?.hasOrgOverride)

// Send on/off — per template, independent of language.
const toggling = ref<string>('')
const onToggle = async (it: TemplateItem, ev: Event) => {
  const enabled = (ev.target as HTMLInputElement).checked
  if (toggling.value) return
  toggling.value = it.key
  const prev = it.enabled
  it.enabled = enabled // optimistic update
  try {
    await put(`/manage/config/email-templates/${encodeURIComponent(it.key)}/enabled`, { enabled })
    // Sync enabled for the same key across every language map (it's language-agnostic).
    for (const l of langs.value) { const li = langItem(l, it.key); if (li) li.enabled = enabled }
  } catch (e: any) {
    it.enabled = prev // roll back
    await dialog.alert({ message: e?.message || t('views.emailTemplates.saveFailed') })
  } finally {
    toggling.value = ''
  }
}

const editingMeta = computed(() => (editingKey.value ? items.value.find(i => i.key === editingKey.value) || null : null))
const editingInitial = computed<Record<string, { subject: string; html: string; text: string }>>(() => {
  const out: Record<string, { subject: string; html: string; text: string }> = {}
  if (!editingKey.value) return out
  for (const l of langs.value) {
    const it = langItem(l, editingKey.value)
    out[l] = { subject: it?.subject || '', html: it?.html || '', text: it?.text || '' }
  }
  return out
})
const editingOverride = computed<Record<string, boolean>>(() => {
  const out: Record<string, boolean> = {}
  if (!editingKey.value) return out
  for (const l of langs.value) out[l] = langItem(l, editingKey.value)?.hasOrgOverride === true
  return out
})

const load = async () => {
  loading.value = true
  try {
    // 1) Take the list metadata (key/category/recipient/variables) and the supported languages from
    //    the default-language catalog.
    const base = await get<TemplateResponse>('/manage/config/email-templates')
    categories.value = base.categories || []
    langs.value = base.langs?.length ? base.langs : ['ko', 'en']
    defaultLang.value = base.defaultLang || langs.value[0] || 'ko'
    items.value = base.items || []

    // 2) Per-language body maps — fetch everything but the default language in parallel.
    const map: Record<string, TemplateItem[]> = { [defaultLang.value]: base.items || [] }
    const others = langs.value.filter(l => l !== defaultLang.value)
    const results = await Promise.all(
      others.map(l => get<TemplateResponse>(`/manage/config/email-templates?lang=${encodeURIComponent(l)}`).catch(() => null)),
    )
    others.forEach((l, i) => { map[l] = results[i]?.items || [] })
    catalogByLang.value = map

    // Default selections for the test form
    const firstItem = items.value[0]
    if (!testKey.value && firstItem) testKey.value = firstItem.key
    if (!testLang.value) testLang.value = defaultLang.value
  } finally {
    loading.value = false
  }
}

// ── Test mail send (results only accumulate on screen; the server stores no history) ──
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
interface TestLogEntry {
  at: string
  to: string
  key: string
  lang: string
  status: 'sent' | 'dev' | 'failed'
  transport?: string
  subject?: string
  error?: string
}
const testKey = ref<string>('')
const testLang = ref<string>('')
const testTo = ref<string>('')
const sendingTest = ref(false)
const testLog = ref<TestLogEntry[]>([])

const canSendTest = computed(() => canEdit.value && !!testKey.value && EMAIL_RE.test(testTo.value.trim()))

const sendTest = async () => {
  if (sendingTest.value || !canSendTest.value) return
  const to = testTo.value.trim()
  const key = testKey.value
  const lang = testLang.value || defaultLang.value
  const at = new Date().toLocaleString()
  sendingTest.value = true
  try {
    const res = await post<{ to: string; key: string; lang: string; subject: string; transport: string; delivered: boolean; devFallback?: boolean }>(
      '/manage/config/email-templates/test', { key, lang, to },
    )
    testLog.value.unshift({
      at, to, key, lang: res.lang || lang,
      status: res.delivered ? 'sent' : 'dev',
      transport: res.transport, subject: res.subject,
    })
  } catch (e: any) {
    testLog.value.unshift({ at, to, key, lang, status: 'failed', error: e?.message || String(e) })
  } finally {
    sendingTest.value = false
  }
}

// After a save or restore with the modal still open, refresh only the list and maps — the modal
// keeps its own state.
const reloadKeepOpen = () => { load() }

const openEditor = (key: string) => { editingKey.value = key }

const seedDefaults = async () => {
  if (seeding.value) return
  // Two ways to seed: fill in what is missing (the safe default), or replace what the org has
  // saved — a template saved before a variable was added to the built-in body keeps missing it,
  // and only an overwrite brings it back.
  const choice = await dialog.confirm3({
    message: t('views.emailTemplates.seedConfirm'),
    confirmLabel: t('views.emailTemplates.seedFillOnly'),
    extraLabel: t('views.emailTemplates.seedOverwrite'),
  })
  if (choice === 'cancel') return
  const overwrite = choice === 'extra'
  if (overwrite && !(await dialog.confirm({ message: t('views.emailTemplates.seedOverwriteConfirm'), danger: true }))) return
  seeding.value = true
  try {
    await post('/manage/config/email-templates/seed', { overwrite })
    await load()
  } catch (e: any) {
    await dialog.alert({ message: e?.message || t('views.emailTemplates.seedFailed') })
  } finally {
    seeding.value = false
  }
}

onMounted(() => {
  load()
  if (authStore.isPlatformAdmin) loadMailConfig()
})
</script>

<style scoped lang="scss">
.mail-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
}

/* .card / .card-title / .card-head / .card-title-icon come from the global stylesheet (main.scss).
   Inside .card-head the title has margin 0. */
.card-title { margin: 0; }
.head-actions { display: flex; gap: var(--space-2); }
/* Compact, like the other in-header buttons — `btn btn-sm` alone still renders at the base 32px. */
.seed-btn {
  height: 28px;
  padding: 0 10px;
  font-size: var(--text-xs);
}
.card-desc { margin-top: var(--space-2); }

/* Form save action bar — a bar flush with the bottom of the card. Left-aligned, like every other
   in-card action row (right alignment is for modal footers). */
.form-actions {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  margin: var(--space-4) calc(var(--space-5) * -1) calc(var(--space-5) * -1);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-25);
  border-top: 1px solid var(--neutral-100);
  border-radius: 0 0 var(--radius-xl) var(--radius-xl);
}

.tpl-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
.tpl-group-title {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: var(--space-2);
}
.tpl-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  border: 1px solid var(--neutral-100);
  background: var(--neutral-0);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
  margin-bottom: var(--space-2);

  &:hover { border-color: var(--neutral-200); }
  &.off { opacity: 0.6; }
}
.tpl-item-open {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  flex: 1;
  min-width: 0;
  text-align: left;
  border: none;
  background: none;
  padding: var(--space-1) 0;
  cursor: pointer;
}

/* Send on/off switch */
.tpl-switch { display: inline-flex; align-items: center; flex-shrink: 0; cursor: pointer; }
.tpl-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
.tpl-switch-track {
  position: relative;
  width: 34px;
  height: 18px;
  border-radius: var(--radius-full);
  background: var(--neutral-300);
  transition: background .15s;

  &::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: var(--neutral-0);
    transition: transform .15s;
  }
}
.tpl-switch input:checked + .tpl-switch-track { background: var(--primary-500); }
.tpl-switch input:checked + .tpl-switch-track::after { transform: translateX(16px); }
.tpl-switch input:disabled + .tpl-switch-track { opacity: 0.5; cursor: default; }

.tpl-item-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.tpl-item-name {
  font-size: var(--text-sm);
  color: var(--neutral-800);
  font-weight: 600;
}
.tpl-item-recipient { font-size: var(--text-xs); color: var(--neutral-500); }
.tpl-item-badges { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; flex-shrink: 0; }
.tpl-item-chevron { color: var(--neutral-400); margin-left: 2px; }

.chip {
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 1px 7px;
  border-radius: var(--radius-full);
  color: var(--neutral-600);
  background: var(--neutral-100);
}
.chip.channel { color: var(--primary-600); background: var(--primary-50); }
.chip.override { color: var(--warning-700, var(--warning-base)); background: var(--warning-light, var(--warning-50)); }
.chip.off { color: var(--neutral-500); background: var(--neutral-100); }

.empty { text-align: left; padding: 0; }

/* Test mail send */

.test-form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: var(--space-3);
}
.test-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 200px;
  min-width: 0;
}
.test-field-lang { flex: 0 0 140px; }
.test-field-to { flex: 2 1 240px; }
.test-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-600);
}
.test-input {
  height: 36px;
  padding: 0 var(--space-3);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-900);
  font-size: var(--text-sm);

  &:focus { outline: none; border-color: var(--primary-500); }
}
select.test-input { cursor: pointer; }
.test-send { flex: 0 0 auto; height: 36px; }

.test-log { margin-top: var(--space-4); }
.test-log-title {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: var(--space-2);
}
.test-log-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.test-log-item {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3);
}
.test-log-status {
  flex-shrink: 0;
  font-size: var(--text-xxs);
  font-weight: 600;
  padding: 2px 8px;
  border-radius: var(--radius-full);
  white-space: nowrap;

  &.sent { color: var(--success-700, var(--success-base)); background: var(--success-light, var(--success-50)); }
  &.dev { color: var(--neutral-600); background: var(--neutral-100); }
  &.failed { color: var(--danger-700, var(--danger-base)); background: var(--danger-light, var(--danger-50)); }
}
.test-log-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.test-log-line { font-size: var(--text-sm); color: var(--neutral-800); }
.test-log-line b { font-family: var(--font-mono); font-size: var(--text-xs); }
.test-log-sub { font-size: var(--text-xs); color: var(--neutral-500); }
.test-log-subject { font-size: var(--text-xs); color: var(--neutral-600); margin-top: 2px; }

.transport-form { display: flex; flex-direction: column; gap: var(--space-3); max-width: 520px; margin-top: var(--space-3); }
.tf-row { display: flex; flex-direction: column; gap: var(--space-1); }
.tf-row-inline { flex-direction: row; align-items: center; gap: var(--space-2); }
.tf-label { font-size: var(--text-sm); font-weight: 500; color: var(--neutral-600); }
.tf-input { padding: 8px 10px; border: 1px solid var(--neutral-200); border-radius: var(--radius-sm); font-size: var(--text-sm); color: var(--neutral-800); background: var(--neutral-0); }
.tf-hint { font-size: var(--text-xs); color: var(--neutral-500); margin: 4px 0 0; }
</style>
