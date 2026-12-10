<template>
  <div class="device-auth-wrap">
    <section class="card">
      <header class="card-head">
        <h2 class="card-title">{{ t("pages.deviceAuth.title") }}</h2>
      </header>
      <p class="card-desc">{{ t("pages.deviceAuth.subtitle") }}</p>

      <div v-if="!userCode" class="missing">
        <p>{{ t("pages.deviceAuth.missingCode") }}</p>
        <label class="manual-label">{{ t("pages.deviceAuth.enterCode") }}</label>
        <input
          v-model="manualCode"
          type="text"
          class="field code-input"
          placeholder="ABCD-EFGH"
          maxlength="9"
          @keyup.enter="applyManualCode"
        />
        <button type="button" class="btn btn-lg btn-primary" :disabled="!manualCode" @click="applyManualCode">
          {{ t("common.next") }}
        </button>
      </div>

      <LoadingInline v-else-if="loading" block :label="t('pages.deviceAuth.loading')" />

      <div v-else-if="loadError" class="result neutral">
        <h3>{{ t("pages.deviceAuth.unavailableTitle") }}</h3>
        <p>{{ loadError }}</p>
      </div>

      <template v-else-if="result === null && request">
        <!-- Everything below comes from GET /oauth/device/requests/:code, i.e. from what the server
             recorded when the app started the flow. Nothing here is read out of the URL. -->
        <div class="app-box">
          <div class="app-line">
            <span class="app-name">{{ request.client.displayName }}</span>
            <span class="trust" :class="request.client.trustLevel">
              {{ request.client.trustLevel === "verified" ? t("pages.deviceAuth.verified") : t("pages.deviceAuth.unverified") }}
            </span>
          </div>
          <p class="app-meta">
            {{ request.client.publisher || t("pages.deviceAuth.publisherUnknown") }}
            <span class="app-id">· {{ request.client.clientId }}</span>
          </p>
          <a v-if="request.client.website" class="app-site" :href="request.client.website" target="_blank" rel="noopener noreferrer">
            {{ request.client.website }}
          </a>
        </div>

        <p v-if="request.client.trustLevel !== 'verified'" class="warn danger">
          {{ t("pages.deviceAuth.unverifiedWarn") }}
        </p>

        <div class="code-row">
          <span class="code-label">{{ t("pages.deviceAuth.codeLabel") }}</span>
          <code class="code">{{ request.userCode }}</code>
        </div>

        <h4 class="section-title">{{ t("pages.deviceAuth.scopesTitle") }}</h4>
        <ul class="scope-list">
          <li v-for="s in request.scopes" :key="s.scope" class="scope-item" :class="{ privileged: s.privileged }">
            <label>
              <input type="checkbox" :value="s.scope" v-model="selected" />
              <span class="scope-text">
                <span class="scope-name">{{ scopeLabel(s.scope) }}</span>
                <span class="scope-desc">{{ scopeDesc(s.scope) }}</span>
              </span>
              <span v-if="s.privileged" class="scope-flag">{{ t("scopes.privileged") }}</span>
            </label>
          </li>
        </ul>

        <p class="lifetime">{{ t("pages.deviceAuth.lifetime", { days: lifetimeDays }) }}</p>
        <p class="warn">{{ t("pages.deviceAuth.warn") }}</p>

        <div class="actions">
          <button type="button" class="btn btn-lg btn-ghost" :disabled="!!busy" @click="onDeny">
            <span v-if="busy === 'deny'" class="btn-spin"></span>
            {{ t("pages.deviceAuth.deny") }}
          </button>
          <button type="button" class="btn btn-lg btn-primary" :disabled="!!busy || !selected.length" @click="onApprove">
            <span v-if="busy === 'approve'" class="btn-spin"></span>
            {{ t("pages.deviceAuth.approve") }}
          </button>
        </div>
        <p v-if="!selected.length" class="hint-inline">{{ t("scopes.selectAtLeastOne") }}</p>
        <p v-if="error" class="error-text">{{ error }}</p>
      </template>

      <div v-else-if="result === 'approved'" class="result success">
        <h3>{{ t("pages.deviceAuth.approvedTitle") }}</h3>
        <p>{{ t("pages.deviceAuth.approvedDesc", { client: resultClient }) }}</p>
        <p>{{ t("pages.deviceAuth.approvedScopes", { scopes: grantedScopes }) }}</p>
        <p class="hint">{{ t("pages.deviceAuth.closeHint") }}</p>
      </div>

      <div v-else-if="result === 'denied'" class="result neutral">
        <h3>{{ t("pages.deviceAuth.deniedTitle") }}</h3>
        <p>{{ t("pages.deviceAuth.deniedDesc") }}</p>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useI18n } from "vue-i18n";
import { get, post } from "@/api/client";
import LoadingInline from "@/components/LoadingInline.vue";
import { scopeDescKey, scopeLabelKey } from "@/utils/scopes";

type ConsentScope = { scope: string; privileged: boolean }
type ConsentRequest = {
  userCode: string
  client: { clientId: string; displayName: string; publisher: string | null; website: string | null; trustLevel: string }
  scopes: ConsentScope[]
  defaultScopes: string[]
  tokenLifetimeSeconds: number
  consentVersion: number
  expiresAt: string | null
}

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();

const initialCode = String(route.query.user_code || "").toUpperCase();
const userCode = ref(initialCode);
const manualCode = ref("");
const busy = ref<"" | "approve" | "deny">("");
const error = ref("");
const loading = ref(false);
const loadError = ref("");
const request = ref<ConsentRequest | null>(null);
const selected = ref<string[]>([]);
const result = ref<null | "approved" | "denied">(null);
const resultClient = ref("");
const grantedScopes = ref("");

const lifetimeDays = computed(() => Math.max(1, Math.round((request.value?.tokenLifetimeSeconds || 0) / 86400)));

// Scope wording is looked up locally by the server-supplied scope id. The requesting app never gets
// to write what the user reads.
function scopeLabel(scope: string) {
  const key = scopeLabelKey(scope);
  return te(key) ? t(key) : scope;
}
function scopeDesc(scope: string) {
  const key = scopeDescKey(scope);
  return te(key) ? t(key) : "";
}

async function loadRequest() {
  if (!userCode.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    const r = await get<ConsentRequest>(`/oauth/device/requests/${encodeURIComponent(userCode.value)}`);
    request.value = r;
    // Pre-ticked: the non-privileged scopes the app asked for. Anything privileged stays off until
    // the user turns it on deliberately.
    selected.value = [...(r.defaultScopes || [])];
  } catch (err: any) {
    loadError.value = err?.message || t("pages.deviceAuth.error");
  } finally {
    loading.value = false;
  }
}

watch(userCode, loadRequest, { immediate: true });

function applyManualCode() {
  const c = manualCode.value.trim().toUpperCase();
  if (!c) return;
  userCode.value = c;
  router.replace({ path: "/oauth/device", query: { user_code: c } });
}

async function onApprove() {
  if (busy.value || !request.value || !selected.value.length) return;
  busy.value = "approve";
  error.value = "";
  try {
    const r = await post<{ clientName?: string; clientId?: string; scopes?: string[] }>(
      "/oauth/device/approve",
      {
        user_code: userCode.value,
        approved_scopes: selected.value,
        consent_version: request.value.consentVersion,
      },
    );
    resultClient.value = r?.clientName || r?.clientId || "";
    grantedScopes.value = (r?.scopes || []).map(scopeLabel).join(", ");
    result.value = "approved";
  } catch (err: any) {
    error.value = err?.message || t("pages.deviceAuth.error");
  } finally {
    busy.value = "";
  }
}

async function onDeny() {
  if (busy.value) return;
  busy.value = "deny";
  error.value = "";
  try {
    await post("/oauth/device/deny", { user_code: userCode.value });
    result.value = "denied";
  } catch (err: any) {
    error.value = err?.message || t("pages.deviceAuth.error");
  } finally {
    busy.value = "";
  }
}
</script>

<style scoped lang="scss">
.device-auth-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
  display: flex;
  justify-content: center;
}

/* The standalone card for the auth screen — more padding and width than the global card, plus a margin-top to center it on the page */
.card {
  padding: var(--space-6);
  width: min(520px, calc(100vw - 32px));
  margin-top: var(--space-6);
}

.card-head { margin-bottom: var(--space-2); }
.card-title {
  font-size: var(--text-lg);
  margin: 0;
}
.card-desc {
  color: var(--neutral-600);
  margin: 0 0 var(--space-5) 0;
  line-height: 1.5;
}

/* Identity of the requesting app — server data only. */
.app-box {
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-3);
}
.app-line {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.app-name { font-size: var(--text-md); font-weight: 700; }
.trust {
  font-size: var(--text-xs);
  padding: 2px var(--space-2);
  border-radius: var(--radius-sm);

  &.verified { background: var(--success-light); color: var(--success-dark); }
  &.unverified { background: var(--warning-light); color: var(--warning-dark); }
}
.app-meta {
  margin: var(--space-1) 0 0 0;
  font-size: var(--text-sm);
  color: var(--neutral-600);
}
.app-id { font-family: var(--font-mono); font-size: var(--text-xs); color: var(--neutral-500); }
.app-site { font-size: var(--text-xs); color: var(--primary-700); }

.code-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-3) var(--space-4);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-4);
}
.code-label { font-size: var(--text-sm); color: var(--neutral-600); }
.code {
  font-family: var(--font-mono);
  font-size: var(--text-xl);
  font-weight: 700;
  letter-spacing: 2px;
  color: var(--primary-700);
  background: transparent;
  padding: 0;
}

.section-title {
  font-size: var(--text-sm);
  margin: 0 0 var(--space-2) 0;
}

.scope-list {
  list-style: none;
  margin: 0 0 var(--space-3) 0;
  padding: 0;
  display: grid;
  gap: var(--space-1);
}
.scope-item {
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-sm);

  label {
    display: flex;
    align-items: flex-start;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    cursor: pointer;
  }
  input { margin-top: 3px; }
  .scope-text { display: grid; flex: 1; }
  .scope-name { font-size: var(--text-sm); }
  .scope-desc { font-size: var(--text-xs); color: var(--neutral-600); line-height: 1.4; }
  .scope-flag {
    font-size: var(--text-xs);
    color: var(--danger-dark);
    background: var(--danger-light);
    border-radius: var(--radius-sm);
    padding: 1px var(--space-2);
    align-self: center;
  }
  &.privileged { border-color: var(--danger-light); }
}

.lifetime {
  font-size: var(--text-sm);
  color: var(--neutral-600);
  margin: 0 0 var(--space-3) 0;
}

.warn {
  font-size: var(--text-sm);
  color: var(--neutral-700);
  background: var(--warning-light, var(--neutral-50));
  border-left: 3px solid var(--warning, var(--neutral-300));
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  margin-bottom: var(--space-5);
  line-height: 1.5;

  /* The unverified-app warning is the one the user must not skim past. */
  &.danger {
    color: var(--danger-dark);
    background: var(--danger-light);
    border-left-color: var(--danger);
    margin-bottom: var(--space-4);
  }
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}

/* Only the "deny" button (ghost) turns danger-colored on hover as a warning — the global .btn-ghost is neutral, so it's overridden here alone. */
.btn-ghost:hover:not(:disabled) {
  color: var(--danger-dark);
  border-color: var(--danger-light);
}

.hint-inline {
  margin-top: var(--space-2);
  text-align: right;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.error-text {
  margin-top: var(--space-3);
  color: var(--danger-dark);
  font-size: var(--text-sm);
}

.missing {
  display: grid;
  gap: var(--space-2);

  p { font-size: var(--text-sm); color: var(--neutral-600); margin: 0 0 var(--space-2) 0; }
  .manual-label { font-size: var(--text-xs); color: var(--neutral-500); }
  .code-input {
    font-family: var(--font-mono);
    font-size: var(--text-md);
    letter-spacing: 2px;
    text-transform: uppercase;
  }
  .btn { justify-self: flex-end; }
}

.result {
  padding: var(--space-4);
  border-radius: var(--radius-md);

  h3 { margin: 0 0 var(--space-2) 0; font-size: var(--text-md); }
  p { margin: 0 0 var(--space-1) 0; font-size: var(--text-sm); line-height: 1.5; }
  .hint { color: var(--neutral-500); font-size: var(--text-xs); }

  &.success {
    background: var(--success-light);
    color: var(--success-dark);
    h3 { color: var(--success-dark); }
  }
  &.neutral {
    background: var(--neutral-50);
    color: var(--neutral-700);
  }
}

</style>
