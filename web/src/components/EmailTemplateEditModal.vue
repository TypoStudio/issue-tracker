<template>
  <div class="fixed inset-0 flex justify-center items-center z-[1000] p-6" style="background: rgba(26, 29, 36, 0.55)" :style="{ zIndex }" @click.self="requestClose()">
    <div class="bg-neutral-0 rounded-lg w-full max-w-[760px] max-h-[88vh] flex flex-col overflow-hidden shadow-xl" role="dialog" aria-modal="true">
      <div class="flex items-start justify-between gap-2 shrink-0 px-5 pt-5" v-drag-handle>
        <div class="flex flex-col gap-0.5 min-w-0">
          <h2 class="m-0 font-mono text-md font-bold text-neutral-900 break-all" :title="meta.key">{{ templateName(meta.key) }}</h2>
          <span class="text-xs text-neutral-500">{{ recipientDesc(meta.key, meta.recipient) }}</span>
        </div>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClose()">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
        </button>
      </div>

      <div class="flex-1 overflow-y-auto px-5 pb-2">
      <p class="text-xs text-neutral-500 my-2 mb-3">{{ t('views.emailTemplates.modalNote') }}</p>

      <!-- language tabs (the mail entry is shared; only the body is edited per language) -->
      <div class="etm-lang-tabs">
        <button
          v-for="l in langs"
          :key="l"
          type="button"
          class="etm-lang-tab"
          :class="{ active: l === activeLang, dirty: isDirty(l) }"
          @click="activeLang = l"
        >
          {{ t('views.emailTemplates.lang.' + l) }}
          <span v-if="isDirty(l)" class="w-1.5 h-1.5 rounded-full bg-warning" :title="t('views.emailTemplates.unsavedLang')"></span>
        </button>
      </div>

      <div class="etm-body">
        <div class="flex flex-col gap-2 min-w-0">
          <label class="text-xs font-medium text-neutral-600 mt-2">{{ t('views.emailTemplates.subject') }}</label>
          <input ref="subjectEl" v-model="form.subject" class="field" :readonly="!canEdit" :placeholder="t('views.emailTemplates.subjectPlaceholder')" />

          <label class="text-xs font-medium text-neutral-600 mt-2">{{ t('views.emailTemplates.html') }}</label>
          <textarea v-model="form.html" class="field area" rows="9" :readonly="!canEdit" :placeholder="t('views.emailTemplates.htmlPlaceholder')"></textarea>

          <label class="text-xs font-medium text-neutral-600 mt-2">{{ t('views.emailTemplates.text') }}</label>
          <textarea v-model="form.text" class="field area" rows="4" :readonly="!canEdit" :placeholder="t('views.emailTemplates.textPlaceholder')"></textarea>
        </div>

        <aside class="min-w-0">
          <div class="text-xs font-semibold text-neutral-600 mb-2">{{ t('views.emailTemplates.variables') }}</div>
          <p v-if="!meta.vars.length" class="text-xs text-neutral-500 m-0">{{ t('views.emailTemplates.noVariables') }}</p>
          <div class="flex flex-wrap gap-1">
            <button
              v-for="v in meta.vars"
              :key="v"
              type="button"
              class="etm-var-chip"
              :disabled="!canEdit"
              :title="t('views.emailTemplates.insertVar')"
              @click="insertVar(v)"
            >{{ varToken(v) }}</button>
          </div>
        </aside>
      </div>

      <p v-if="error" class="text-xs text-danger mt-3 mb-0">{{ error }}</p>
      </div>

      <div class="flex items-center gap-2 shrink-0 py-3 px-4 bg-neutral-25 border-t border-x-0 border-b-0 border-solid border-neutral-100 rounded-b-lg">
        <button type="button" class="btn btn-outline" :disabled="previewing" @click="runPreview">
          <span v-if="previewing" class="btn-spin"></span>
          {{ t('views.emailTemplates.preview') }}
        </button>
        <button
          v-if="canEdit && overrideByLang[activeLang]"
          type="button"
          class="btn btn-outline text-danger border-danger"
          :disabled="restoring"
          @click="restoreDefault"
        >
          <span v-if="restoring" class="btn-spin"></span>
          {{ t('views.emailTemplates.restoreDefault') }}
        </button>
        <span class="flex-1"></span>
        <span v-if="savedFlash" class="text-xs text-success font-semibold">{{ t('views.emailTemplates.saved') }}</span>
        <button type="button" class="btn btn-ghost" @click="requestClose()">{{ t('common.close') }}</button>
        <button v-if="canEdit" type="button" class="btn btn-primary" :disabled="saving" @click="save">
          <span v-if="saving" class="btn-spin"></span>
          {{ t('common.save') }}
        </button>
      </div>
    </div>

    <!-- Preview output — its own popup, centered and draggable by the header -->
    <div v-if="previewResult" class="fixed inset-0 z-[1300]" @click.self="previewResult = null">
      <div class="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-neutral-0 border border-solid border-neutral-200 rounded-md shadow-lg w-[min(640px,calc(100vw-32px))] max-h-[min(85vh,calc(100vh-32px))] flex flex-col overflow-hidden p-3" role="dialog" aria-modal="true">
        <div class="flex items-center justify-between mb-3 shrink-0" v-drag-handle>
          <h3 class="m-0 text-md font-bold text-neutral-900">{{ t('views.emailTemplates.previewResult') }}</h3>
          <button type="button" class="modal-close" :aria-label="t('common.close')" @click="previewResult = null">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
          </button>
        </div>
        <div class="flex-1 overflow-y-auto">
        <div class="text-sm text-neutral-800 mb-2"><strong>{{ t('views.emailTemplates.subject') }}:</strong> {{ previewResult.subject }}</div>
        <div class="border border-solid border-neutral-100 rounded-md p-3 bg-neutral-0 text-sm text-neutral-900 overflow-x-auto" v-html="previewResult.html"></div>
        <pre class="mt-2 font-mono text-xs text-neutral-600 whitespace-pre-wrap break-words">{{ previewResult.text }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, nextTick } from 'vue'
import { useI18n } from 'vue-i18n'
import { get, put, del, post } from '@/api/client'
import { useAuthStore } from '@/stores/authStore'
import { useOrgStore } from '@/stores/orgStore'
import { SITE_NAME } from '@/utils/siteName'
import { useModalDismiss } from '@/composables/useModalDismiss'
import { actionIcon } from '@/utils/uiIcons'

interface TemplateItem {
  key: string; category: string; channel: string; recipient: string; vars: string[]
  lang: string; subject: string; html: string; text: string; enabled: boolean; source: string; hasOrgOverride: boolean
}
interface LangForm { subject: string; html: string; text: string }

const props = defineProps<{
  meta: TemplateItem
  langs: string[]
  initial: Record<string, LangForm>
  initialOverride: Record<string, boolean>
  canEdit: boolean
}>()
const emit = defineEmits<{ close: []; saved: [] }>()

const { t } = useI18n()
const authStore = useAuthStore()
const orgStore = useOrgStore()

const activeLang = ref<string>(props.langs[0] || 'ko')

// Preview variable values — member and org variables use the real values of the current org and signed-in user,
// while issue and link variables get sample values. The backend substitutes only the variables the template actually uses.
const buildPreviewVars = (lang: string): Record<string, string> => {
  const user = authStore.currentUser
  const origin = window.location.origin
  const slug = orgStore.activeSlug || 'org'
  const name = (user?.name || user?.email || (lang === 'en' ? 'Jane Doe' : '홍길동'))
  const email = user?.email || 'user@example.com'
  const sampleMessage = lang === 'en'
    ? `${name} updated SAMPLE-123 Example issue.`
    : `${name}님이 SAMPLE-123 예시 이슈를 업데이트했습니다.`
  const sampleDetail = lang === 'en'
    ? 'Status: Backlog → In Progress\nPriority: Medium → High'
    : '상태: 백로그 → 진행 중\n우선순위: 보통 → 높음'
  const sampleDetailBlock = `<div style="white-space:pre-wrap;background:#f6f8fa;border:1px solid #e5e7eb;border-radius:6px;padding:10px 12px;margin:8px 0;color:#374151;">${sampleDetail}</div>`
  return {
    // real values
    siteName: SITE_NAME,
    orgName: orgStore.activeOrgName || slug,
    orgSlug: slug,
    userName: name,
    applicantName: name,
    applicantEmail: email,
    inviterName: name,
    actorName: name,
    expireMins: '30',
    approved: 'false',
    loginLink: `${origin}/login`,
    manageLink: `${origin}/${encodeURIComponent(slug)}/users`,
    inviteLink: `${origin}/${encodeURIComponent(slug)}/signup?invite=sample-token`,
    resetLink: `${origin}/reset-password?token=sample-token`,
    // issue-related — samples
    issueCode: 'SAMPLE-123',
    issueTitle: lang === 'en' ? 'Example issue' : '예시 이슈',
    message: sampleMessage,
    detail: sampleDetail,
    detailBlock: sampleDetailBlock,
    issueLink: `${origin}/${encodeURIComponent(slug)}/issue/SAMPLE-123`,
  }
}

// Per-language edit forms — the mail entry is shared and only the body is managed per language.
const forms = reactive<Record<string, LangForm>>({})
const baseline = reactive<Record<string, LangForm>>({})
const overrideByLang = reactive<Record<string, boolean>>({})
for (const l of props.langs) {
  const src = props.initial[l] || { subject: '', html: '', text: '' }
  forms[l] = { ...src }
  baseline[l] = { ...src }
  overrideByLang[l] = props.initialOverride[l] === true
}

const EMPTY_FORM: LangForm = { subject: '', html: '', text: '' }
// forms is populated for every supported language so it always exists, but a fallback keeps the indexed access type-safe.
const form = computed<LangForm>(() => forms[activeLang.value] ?? EMPTY_FORM)
const subjectEl = ref<HTMLInputElement | null>(null)

const saving = ref(false)
const restoring = ref(false)
const previewing = ref(false)
const savedFlash = ref(false)
const error = ref<string | null>(null)
const previewResult = ref<{ subject: string; html: string; text: string } | null>(null)

const varToken = (v: string) => `{{${v}}}`
// Template keys (issue.assigned, …) have their dots replaced with _ to avoid colliding with i18n path segments. Missing entries fall back to the key or the original text.
const templateName = (key: string) => t('views.emailTemplates.names.' + key.replace(/\./g, '_'), key)
const recipientDesc = (key: string, fallback: string) => t('views.emailTemplates.recipients.' + key.replace(/\./g, '_'), fallback)

const isDirty = (l: string) => {
  const a = forms[l]; const b = baseline[l]
  if (!a || !b) return false
  return a.subject !== b.subject || a.html !== b.html || a.text !== b.text
}

// ESC/overlay/close — registers in modalStack and confirms when there are unsaved changes.
const { requestClose, zIndex } = useModalDismiss({
  onClose: () => emit('close'),
  isDirty: () => props.canEdit && props.langs.some((l) => isDirty(l)),
})

const insertVar = (v: string) => {
  if (!props.canEdit) return
  const token = varToken(v)
  const el = subjectEl.value
  if (el && typeof el.selectionStart === 'number') {
    const s = el.selectionStart; const e = el.selectionEnd ?? s
    form.value.subject = form.value.subject.slice(0, s) + token + form.value.subject.slice(e)
    nextTick(() => { el.focus(); el.selectionStart = el.selectionEnd = s + token.length })
  } else {
    form.value.subject = `${form.value.subject}${token}`
  }
}

const key = () => encodeURIComponent(props.meta.key)

const save = async () => {
  if (saving.value) return
  saving.value = true
  error.value = null
  try {
    // PUT per language, changed entries only. The mail key is shared, so it's stored under a language subkey.
    for (const l of props.langs) {
      const f = forms[l]
      if (!f || !isDirty(l)) continue
      await put(`/manage/config/email-templates/${key()}/${encodeURIComponent(l)}`, {
        subject: f.subject, html: f.html, text: f.text,
      })
      baseline[l] = { ...f }
      overrideByLang[l] = true
    }
    savedFlash.value = true
    setTimeout(() => { savedFlash.value = false }, 2000)
    emit('saved')
  } catch (e: any) {
    error.value = e?.message || t('views.emailTemplates.saveFailed')
  } finally {
    saving.value = false
  }
}

const restoreDefault = async () => {
  if (restoring.value) return
  const l = activeLang.value
  restoring.value = true
  error.value = null
  try {
    await del(`/manage/config/email-templates/${key()}/${encodeURIComponent(l)}`)
    // Read the restored defaults back and apply them to the form.
    const data = await get<{ items: TemplateItem[] }>(`/manage/config/email-templates?lang=${encodeURIComponent(l)}`)
    const it = (data.items || []).find((i: TemplateItem) => i.key === props.meta.key)
    if (it) {
      const next = { subject: it.subject || '', html: it.html || '', text: it.text || '' }
      forms[l] = { ...next }
      baseline[l] = { ...next }
      overrideByLang[l] = it.hasOrgOverride === true
    }
    previewResult.value = null
    emit('saved')
  } catch (e: any) {
    error.value = e?.message || t('views.emailTemplates.restoreFailed')
  } finally {
    restoring.value = false
  }
}

const runPreview = async () => {
  if (previewing.value) return
  previewing.value = true
  error.value = null
  try {
    previewResult.value = await post<{ subject: string; html: string; text: string }>(
      '/manage/config/email-templates/preview',
      { subject: form.value.subject, html: form.value.html, text: form.value.text, vars: buildPreviewVars(activeLang.value) },
    )
  } catch (e: any) {
    error.value = e?.message || t('views.emailTemplates.previewFailed')
  } finally {
    previewing.value = false
  }
}
</script>

<style scoped lang="scss">
.etm-lang-tabs {
  display: flex;
  gap: var(--space-1);
  border-bottom: 1px solid var(--neutral-100);
  margin-bottom: var(--space-4);
}
.etm-lang-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: none;
  background: none;
  padding: var(--space-2) var(--space-3);
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-500);
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;

  &:hover { color: var(--neutral-800); }
  &.active { color: var(--primary-600); border-bottom-color: var(--primary-500); }
}

.etm-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 180px;
  gap: var(--space-4);

  @media (max-width: 680px) { grid-template-columns: 1fr; }
}

.field {
  width: 100%;
  min-height: 32px;
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  font: inherit;
  font-size: var(--text-sm);
  color: var(--neutral-900);
  background: var(--neutral-0);

  &:focus { outline: none; border-color: var(--primary-400); }
  &[readonly] { background: var(--neutral-25); color: var(--neutral-600); }
}
.field.area { font-family: var(--font-mono); font-size: var(--text-xs); resize: vertical; line-height: 1.5; }

.etm-var-chip {
  font-family: var(--font-mono);
  font-size: var(--text-xxs);
  color: var(--primary-600);
  background: var(--primary-50);
  border: 1px solid var(--primary-100, var(--neutral-200));
  border-radius: var(--radius-sm);
  padding: 2px 6px;
  cursor: pointer;

  &:hover:not(:disabled) { background: var(--primary-100, var(--neutral-100)); }
  &:disabled { cursor: default; opacity: 0.7; }
}
</style>
