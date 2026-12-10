<template>
  <div class="oauth-auth-wrap">
    <section class="card">
      <header class="card-head">
        <h2 class="card-title">{{ t("pages.oauthAuthorize.title") }}</h2>
      </header>

      <template v-if="invalid">
        <p class="card-desc">{{ t("pages.oauthAuthorize.invalid") }}</p>
      </template>

      <template v-else-if="result === null">
        <p class="card-desc">{{ t("pages.oauthAuthorize.subtitle", { client: clientLabel }) }}</p>

        <div class="detail-row">
          <span class="detail-label">{{ t("pages.oauthAuthorize.appLabel") }}</span>
          <span class="detail-value">{{ clientLabel }}</span>
        </div>
        <div class="detail-row detail-row-stack">
          <span class="detail-label">{{ t("pages.oauthAuthorize.scopeLabel") }}</span>
          <ul class="scope-list">
            <li v-for="s in requestedScopes" :key="s" class="scope-item" :class="{ privileged: isPrivilegedScope(s) }">
              <label>
                <input type="checkbox" :value="s" v-model="selected" />
                <span class="scope-text">
                  <span class="scope-name">{{ scopeName(s) }}</span>
                  <span v-if="scopeDesc(s)" class="scope-desc">{{ scopeDesc(s) }}</span>
                </span>
                <span v-if="isPrivilegedScope(s)" class="scope-flag">{{ t("scopes.privileged") }}</span>
              </label>
            </li>
          </ul>
        </div>

        <p class="warn">{{ t("pages.oauthAuthorize.warn") }}</p>

        <div class="actions">
          <button type="button" class="btn btn-lg btn-ghost" :disabled="!!busy" @click="onDeny">
            {{ t("pages.oauthAuthorize.deny") }}
          </button>
          <button type="button" class="btn btn-lg btn-primary" :disabled="!!busy || !selected.length" @click="onApprove">
            <span v-if="busy === 'approve'" class="btn-spin"></span>
            {{ t("pages.oauthAuthorize.approve") }}
          </button>
        </div>
        <p v-if="!selected.length" class="hint-inline">{{ t("scopes.selectAtLeastOne") }}</p>
        <p v-if="error" class="error-text">{{ error }}</p>
      </template>

      <div v-else-if="result === 'approved'" class="result success">
        <h3>{{ t("pages.oauthAuthorize.approvedTitle") }}</h3>
        <p>{{ t("pages.oauthAuthorize.approvedDesc") }}</p>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import { useI18n } from "vue-i18n";
import { post } from "@/api/client";
import { isPrivilegedScope, parseScopes, scopeDescKey, scopeLabelKey } from "@/utils/scopes";

const { t, te } = useI18n();
const route = useRoute();

const q = route.query;
const responseType = String(q.response_type || "");
const clientId = String(q.client_id || "");
const redirectUri = String(q.redirect_uri || "");
const codeChallenge = String(q.code_challenge || "");
const codeChallengeMethod = String(q.code_challenge_method || "");
const scope = String(q.scope || "");
// What the server grants when a client requests nothing — mirrors DEFAULT_SCOPES in
// api/src/config/scopes.js, so the screen shows what will actually be issued.
const DEFAULT_SCOPES = ["issues:read", "issues:write", "comments:write"];
const state = String(q.state || "");

const busy = ref<"" | "approve">("");
const error = ref("");
const result = ref<null | "approved">(null);

// Schemes the consent screen will navigate to. Mirrors the server allowlist in
// api/src/services/oauthService.js — the check has to exist on both sides, because this view
// navigates to redirect_uri on the *deny* path too, without ever asking the server.
// `javascript:` and `data:` here mean script execution on this app's own origin (SEC-15).
// Keep in step with ALLOWED_PRIVATE_SCHEMES in api/src/services/oauthService.js. Both lists have to
// agree: the server decides what may register, this one decides what the browser is sent to — and on
// the deny path below, this is the only check that runs.
const SAFE_REDIRECT_SCHEMES = new Set(["https:", "sitk:"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function isSafeRedirect(uri: string): boolean {
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.protocol === "http:") return LOOPBACK_HOSTS.has(u.hostname.toLowerCase());
  return SAFE_REDIRECT_SCHEMES.has(u.protocol);
}

const invalid = computed(
  () => responseType !== "code" || !clientId || !redirectUri || !codeChallenge || codeChallengeMethod !== "S256"
    || !isSafeRedirect(redirectUri)
);

// Decodes the client_id (a JWT) payload without verifying the signature, to obtain client_name and the redirect host for display.
function decodeClientName(): string {
  try {
    const seg = clientId.split(".")[1];
    if (seg) {
      const bin = atob(seg.replace(/-/g, "+").replace(/_/g, "/"));
      const payload = JSON.parse(
        new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))),
      );
      if (payload && typeof payload.cn === "string" && payload.cn) return payload.cn;
    }
  } catch { /* ignore */ }
  try { return new URL(redirectUri).host; } catch { return t("pages.oauthAuthorize.unknownApp"); }
}
const clientLabel = computed(decodeClientName);

// The requested permissions used to be printed as the raw scope string ("issues:read issues:write"),
// which asks the user to approve something written in an identifier they have never seen. The
// wording comes from the shared scopes dictionary — the same one the device-flow consent screen
// uses — keyed by scope id, so a requesting app cannot write what the user reads. A scope this build
// does not know still falls back to its id rather than disappearing from the list.
function requestedScopesOf(raw: string): string[] {
  const parsed = parseScopes(raw);
  return parsed.length ? parsed : DEFAULT_SCOPES;
}
const requestedScopes = computed(() => requestedScopesOf(scope));
// What the user is actually granting. Everything requested starts ticked — this flow is capped at
// the working scopes, so nothing here is privileged — but each one can be turned off, and approving
// with none selected is refused rather than quietly granting the default set.
const selected = ref<string[]>([...requestedScopesOf(scope)]);
const scopeName = (s: string) => (te(scopeLabelKey(s)) ? t(scopeLabelKey(s)) : s);
const scopeDesc = (s: string) => (te(scopeDescKey(s)) ? t(scopeDescKey(s)) : "");

async function onApprove() {
  if (busy.value) return;
  busy.value = "approve";
  error.value = "";
  try {
    const r = await post<{ redirect_to: string }>("/oauth/authorize", {
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: codeChallengeMethod,
      scope: selected.value.join(" "),
      state,
    });
    result.value = "approved";
    // Re-checked on the value actually navigated to, not just the one submitted.
    if (r?.redirect_to && isSafeRedirect(r.redirect_to)) window.location.href = r.redirect_to;
    else if (r?.redirect_to) error.value = t("pages.oauthAuthorize.error");
  } catch (err: any) {
    error.value = err?.message || t("pages.oauthAuthorize.error");
  } finally {
    busy.value = "";
  }
}

function onDeny() {
  // Deny navigates too, and it never touches the server — so refusing here is the only thing
  // standing between "the user declined" and a javascript: URL running on this origin.
  if (!isSafeRedirect(redirectUri)) {
    error.value = t("pages.oauthAuthorize.error");
    return;
  }
  try {
    const url = new URL(redirectUri);
    url.searchParams.set("error", "access_denied");
    if (state) url.searchParams.set("state", state);
    window.location.href = url.toString();
  } catch {
    error.value = t("pages.oauthAuthorize.error");
  }
}
</script>

<style scoped lang="scss">
.oauth-auth-wrap {
  height: 100%;
  overflow-y: auto;
  padding: var(--space-2) 0;
  display: flex;
  justify-content: center;
}

.card {
  padding: var(--space-6);
  width: min(520px, calc(100vw - 32px));
  margin-top: var(--space-6);
}

.card-head { margin-bottom: var(--space-2); }
.card-title { font-size: var(--text-lg); margin: 0; }
.card-desc {
  color: var(--neutral-600);
  margin: 0 0 var(--space-5) 0;
  line-height: 1.5;
}

.detail-row {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-4);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  margin-bottom: var(--space-2);
}
.detail-label { font-size: var(--text-sm); color: var(--neutral-600); min-width: 96px; }
.detail-value {
  font-family: var(--font-mono);
  font-size: var(--text-sm);
  color: var(--neutral-800);
  word-break: break-all;
}

.warn {
  font-size: var(--text-sm);
  color: var(--neutral-700);
  background: var(--warning-light, var(--neutral-50));
  border-left: 3px solid var(--warning, var(--neutral-300));
  padding: var(--space-3);
  border-radius: var(--radius-sm);
  margin: var(--space-4) 0 var(--space-5) 0;
  line-height: 1.5;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
}
.btn-ghost:hover:not(:disabled) {
  color: var(--danger-dark);
  border-color: var(--danger-light);
}

.error-text {
  margin-top: var(--space-3);
  color: var(--danger-dark);
  font-size: var(--text-sm);
}

.result {
  padding: var(--space-4);
  border-radius: var(--radius-md);

  h3 { margin: 0 0 var(--space-2) 0; font-size: var(--text-md); }
  p { margin: 0 0 var(--space-1) 0; font-size: var(--text-sm); line-height: 1.5; }

  &.success {
    background: var(--success-light);
    color: var(--success-dark);
    h3 { color: var(--success-dark); }
  }
}

/* Requested permissions, one per row with its plain-language effect. */
.detail-row-stack {
  display: block;
}
.scope-list {
  list-style: none;
  margin: var(--space-2) 0 0 0;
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
.hint-inline {
  margin-top: var(--space-2);
  text-align: right;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}
</style>
