<template>
  <section class="agent-settings">
    <header class="page-head">
      <h1>{{ $t('agentSettings.title') }}</h1>
      <p class="page-sub">{{ $t('agentSettings.subtitle') }}</p>
    </header>

    <!-- AIW-1-7: what the agent spent this month, in tokens.
         Shown on self-host too — arguably especially there, since the bill lands on the
         customer's own API key and nothing else in the product reports it. -->
    <div v-if="usage" class="card" :class="{ 'sec-collapsed': isSecCollapsed('usage') }">
      <h2 class="sec-head sec-toggle" @click="toggleSec('usage')">{{ $t('agentSettings.usage.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
      <p v-if="!usage.configured" class="page-sub">{{ $t('agentSettings.usage.notConfigured') }}</p>
      <template v-else>
        <p class="page-sub">{{ $t('agentSettings.usage.month', { month: usage.month }) }}</p>
        <dl class="usage-grid">
          <div>
            <dt>{{ $t('agentSettings.usage.input') }}</dt>
            <dd>{{ (usage.org?.inputTokens || 0).toLocaleString() }}</dd>
          </div>
          <div>
            <dt>{{ $t('agentSettings.usage.output') }}</dt>
            <dd>{{ (usage.org?.outputTokens || 0).toLocaleString() }}</dd>
          </div>
          <div>
            <dt>{{ $t('agentSettings.usage.cached') }}</dt>
            <dd>{{ (usage.org?.cacheReadTokens || 0).toLocaleString() }}</dd>
          </div>
          <div>
            <dt>{{ $t('agentSettings.usage.calls') }}</dt>
            <dd>{{ (usage.org?.calls || 0).toLocaleString() }}</dd>
          </div>
        </dl>
        <p class="page-sub">{{ $t('agentSettings.usage.mine', { n: (usage.user?.inputTokens || 0) + (usage.user?.outputTokens || 0) }) }}</p>
      </template>
    </div>

    <div class="card" :class="{ 'sec-collapsed': isSecCollapsed('list') }">
      <h2 class="sec-head sec-toggle" @click="toggleSec('list')">{{ $t('agentSettings.list.title') }}<svg class="sec-chev" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="13" height="13" v-html="actionIcon('chevron-down')"></svg></h2>
      <button class="btn btn-primary btn-sm" :disabled="loading" @click="showForm = true">
        + {{ $t('agentSettings.create.button') }}
      </button>

      <div v-if="error" class="error-msg">{{ error }}</div>

      <div v-if="loading" class="muted">{{ $t('agentSettings.loading') }}</div>
      <div v-else-if="!tokens.length" class="muted">{{ $t('agentSettings.empty') }}</div>
      <table v-else class="token-table">
        <thead>
          <tr>
            <th>{{ $t('agentSettings.col.name') }}</th>
            <th>{{ $t('agentSettings.col.prefix') }}</th>
            <th>{{ $t('agentSettings.col.scopes') }}</th>
            <th>{{ $t('agentSettings.col.expiresAt') }}</th>
            <th>{{ $t('agentSettings.col.lastUsedAt') }}</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="tk in tokens" :key="tk.id">
            <td>{{ tk.name }}</td>
            <td><code>{{ tk.prefix }}…</code></td>
            <td><span v-for="s in (tk.scopes || [])" :key="s" class="chip" :title="scopeHint(s)">{{ scopeName(s) }}</span></td>
            <td>{{ tk.expiresAt ? formatDate(tk.expiresAt, { dateStyle: 'short' }) : $t('agentSettings.never') }}</td>
            <td>{{ tk.lastUsedAt ? formatDate(tk.lastUsedAt, { dateStyle: 'short', timeStyle: 'short' }) : '—' }}</td>
            <td><button class="btn btn-danger btn-sm" @click="revoke(tk.id)">{{ $t('agentSettings.revoke') }}</button></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="showForm" class="card form-card">
      <h2>{{ $t('agentSettings.create.title') }}</h2>

      <label class="form-row">
        <span>{{ $t('agentSettings.form.name') }}</span>
        <input class="field" v-model="form.name" type="text" :placeholder="$t('agentSettings.form.namePlaceholder')" />
      </label>

      <fieldset>
        <legend>{{ $t('agentSettings.form.scopes') }}</legend>
        <label v-for="s in availableScopes" :key="s" class="check">
          <input type="checkbox" :value="s" v-model="form.scopes" />
          <code>{{ s }}</code>
        </label>
      </fieldset>

      <fieldset>
        <legend>{{ $t('agentSettings.form.expiresAt') }}</legend>
        <label class="check"><input type="radio" value="never" v-model="form.expireMode" />{{ $t('agentSettings.never') }}</label>
        <label class="check"><input type="radio" value="30d" v-model="form.expireMode" />30 days</label>
        <label class="check"><input type="radio" value="90d" v-model="form.expireMode" />90 days</label>
        <label class="check"><input type="radio" value="1y" v-model="form.expireMode" />1 year</label>
        <label class="check"><input type="radio" value="custom" v-model="form.expireMode" />{{ $t('agentSettings.form.custom') }}</label>
        <DateField v-if="form.expireMode === 'custom'" v-model="form.customDate" compact />
      </fieldset>

      <label class="form-row">
        <span>{{ $t('agentSettings.form.ipAllowlist') }}</span>
        <textarea class="field" v-model="form.ipAllowlist" rows="3" placeholder="203.0.113.0/24
198.51.100.42"></textarea>
      </label>

      <div class="actions">
        <button class="btn btn-primary" :disabled="creating" @click="submit">{{ creating ? $t('agentSettings.creating') : $t('agentSettings.create.submit') }}</button>
        <button class="btn btn-text" @click="cancel">{{ $t('common.cancel') }}</button>
      </div>
    </div>

    <div v-if="created" class="card success-card">
      <h2>{{ $t('agentSettings.created.title') }}</h2>
      <p class="warn">{{ $t('agentSettings.created.warn') }}</p>
      <pre class="token-display">{{ created.token }}</pre>
      <div class="actions">
        <button class="btn btn-primary" @click="copyCreated">{{ copied ? $t('agentSettings.copied') : $t('agentSettings.copy') }}</button>
        <button class="btn btn-ghost" @click="dismissCreated">{{ $t('agentSettings.dismiss') }}</button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, onMounted, reactive } from 'vue'
import { useI18n } from 'vue-i18n'
import { get, post, del } from '@/api/client'
import { formatDate } from '@/i18n/format'
import { useDialog } from '@/stores/dialogStore'
import { scopeDescKey, scopeLabelKey } from '@/utils/scopes'
import DateField from '@/components/DateField.vue'
import { actionIcon } from '@/utils/uiIcons'
import { useCollapsibleSections } from '@/composables/useCollapsibleSections'

// Sections fold away so a long settings page stays scannable (styles: main.scss).
const { isSecCollapsed, toggleSec } = useCollapsibleSections('agent-settings-collapsed')
const dialog = useDialog()

// Credit balance is deliberately absent: it belongs to the hosted deployment, and this build
// may well be a self-host running on the customer's own key.
const usage = ref<any>(null)
onMounted(() => { void loadUsage() })
async function loadUsage() {
  try {
    usage.value = await get<any>('/agent/usage', { silent: true })
  } catch {
    usage.value = null
  }
}

interface AgentTokenInfo {
  id: string
  name: string
  prefix: string
  createdAt: string | null
  expiresAt: string | null
  lastUsedAt: string | null
  scopes?: string[]
  ipAllowlist?: string[]
}

const { t, te } = useI18n()

// Scope wording, shared with the consent screens — the same permission reads the same everywhere.
const scopeName = (scope: string) => (te(scopeLabelKey(scope)) ? t(scopeLabelKey(scope)) : scope)
const scopeHint = (scope: string) => {
  const desc = te(scopeDescKey(scope)) ? t(scopeDescKey(scope)) : ''
  return desc ? `${scope} — ${desc}` : scope
}

const tokens = ref<AgentTokenInfo[]>([])
const loading = ref(false)
const error = ref('')

const showForm = ref(false)
const creating = ref(false)
const created = ref<{ token: string; info: AgentTokenInfo } | null>(null)
const copied = ref(false)

const availableScopes = [
  'issues:read', 'issues:write', 'issues:delete',
  'comments:write',
  'webhooks:admin', 'agents:admin', 'config:admin',
] as const

const form = reactive({
  name: '',
  scopes: ['issues:read', 'issues:write'] as string[],
  expireMode: 'never' as 'never' | '30d' | '90d' | '1y' | 'custom',
  customDate: '',
  ipAllowlist: '',
})

const load = async () => {
  loading.value = true
  error.value = ''
  try {
    const res = await get<{ tokens: AgentTokenInfo[] }>('/auth/me/tokens')
    tokens.value = res.tokens || []
  } catch (e: any) {
    error.value = e.message || String(e)
  } finally {
    loading.value = false
  }
}

const computeExpiresAt = (): string | null => {
  if (form.expireMode === 'never') return null
  if (form.expireMode === 'custom') {
    if (!form.customDate) return null
    return new Date(form.customDate + 'T23:59:59.999Z').toISOString()
  }
  const days = form.expireMode === '30d' ? 30 : form.expireMode === '90d' ? 90 : 365
  return new Date(Date.now() + days * 86400000).toISOString()
}

const submit = async () => {
  error.value = ''
  if (!form.name.trim()) { error.value = t('agentSettings.errors.nameRequired'); return }
  if (!form.scopes.length) { error.value = t('agentSettings.errors.scopeRequired'); return }
  creating.value = true
  try {
    const ips = form.ipAllowlist.split(/\r?\n|,/).map(s => s.trim()).filter(Boolean)
    const body: Record<string, any> = {
      name: form.name.trim(),
      scopes: form.scopes,
      expiresAt: computeExpiresAt(),
    }
    if (ips.length) body.ipAllowlist = ips
    const res = await post<{ token: string; info: AgentTokenInfo }>('/auth/me/tokens', body)
    created.value = res
    form.name = ''
    form.scopes = ['issues:read', 'issues:write']
    form.expireMode = 'never'
    form.customDate = ''
    form.ipAllowlist = ''
    showForm.value = false
    await load()
  } catch (e: any) {
    error.value = e.message || String(e)
  } finally {
    creating.value = false
  }
}

const cancel = () => { showForm.value = false; error.value = '' }

const copyCreated = async () => {
  if (!created.value) return
  try {
    await navigator.clipboard.writeText(created.value.token)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  } catch { /* ignore */ }
}
const dismissCreated = () => { created.value = null; copied.value = false }

const revoke = async (id: string) => {
  if (!(await dialog.confirm({ message: t('agentSettings.revokeConfirm'), danger: true }))) return
  try { await del(`/auth/me/tokens/${id}`); await load() }
  catch (e: any) { error.value = e.message || String(e) }
}

onMounted(load)
</script>

<style scoped>
/* .btn (plus btn-primary/danger/ghost/sm), .card and .field come from the global stylesheet (main.scss). */
.agent-settings { max-width: 1100px; margin: 0 auto; padding: var(--space-4); display: flex; flex-direction: column; gap: var(--space-4); }
.page-head h1 { font-size: var(--text-2xl); }
.page-sub { color: var(--neutral-500); font-size: var(--text-sm); margin-top: var(--space-1); }
.card h2 { font-size: var(--text-lg); margin: 0 0 var(--space-3); }
.form-row { display: block; margin: var(--space-2) 0; }
.form-row span { display: block; font-size: var(--text-sm); margin-bottom: var(--space-1); }
.form-row .field { width: 100%; }
fieldset { border: 1px solid var(--neutral-150); border-radius: var(--radius-sm); padding: var(--space-2); margin: var(--space-2) 0; }
legend { font-size: var(--text-sm); padding: 0 var(--space-2); }
.check { display: inline-flex; align-items: center; gap: 6px; margin-right: var(--space-3); font-size: var(--text-sm); }
.token-table { width: 100%; border-collapse: collapse; margin-top: var(--space-2); font-size: var(--text-sm); }
.token-table th, .token-table td { text-align: left; padding: 8px; border-bottom: 1px solid var(--neutral-100); }
.chip { display: inline-block; background: var(--neutral-100); border-radius: var(--radius-full); padding: 1px 8px; font-size: var(--text-xs); margin-right: 4px; }
.error-msg { color: var(--danger-500); font-size: var(--text-sm); margin-top: var(--space-2); }
.muted { color: var(--neutral-400); font-size: var(--text-sm); margin-top: var(--space-2); }
.actions { display: flex; gap: var(--space-2); margin-top: var(--space-3); }
.success-card { border-color: var(--success-300); }
.warn { color: var(--warn-600); font-size: var(--text-sm); }
.token-display { background: var(--neutral-50); padding: var(--space-3); border-radius: var(--radius-sm); font-family: var(--font-mono); word-break: break-all; user-select: all; }
.form-card legend { color: var(--neutral-600); }

.usage-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: var(--space-3); margin: var(--space-3) 0; }
.usage-grid dt { font-size: var(--text-xs); color: var(--neutral-500); }
.usage-grid dd { margin: 0; font-size: var(--text-lg); color: var(--neutral-800); }
</style>
