<template>
  <!-- IST-11: turn a CRM ticket into a development issue. The body is assembled server-side and
       deliberately carries no contact name, phone or email. -->
  <div class="modal-overlay ce-overlay" :style="{ zIndex }" @click.self="requestClose">
    <div class="ce-content">
      <div class="ce-header" v-drag-handle>
        <h3 class="ce-title">{{ t('views.crm.escalate.title') }}</h3>
        <button type="button" class="modal-close" :aria-label="t('common.close')" @click="requestClose">
          <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="18" height="18" v-html="actionIcon('close')"></svg>
        </button>
      </div>

      <div class="ce-body">
        <p class="ce-note">{{ t('views.crm.escalate.privacyNote') }}</p>

        <div class="ce-field">
          <span class="ce-label">{{ t('views.crm.escalate.targetProject') }}</span>
          <ProjectPicker
            v-model="targetProjectId"
            :projects="targetProjects"
            :placeholder="t('views.crm.escalate.targetPlaceholder')"
          />
        </div>

        <div class="ce-field">
          <span class="ce-label">{{ t('views.crm.escalate.issueTitle') }}</span>
          <input v-model="title" type="text" class="ce-input" maxlength="200" />
        </div>

        <div class="ce-field">
          <span class="ce-label">{{ t('views.crm.escalate.assignee') }}</span>
          <select v-model="assigneeId" class="ce-input">
            <option value="">{{ t('views.crm.escalate.assigneeNone') }}</option>
            <option v-for="a in candidates" :key="a.id" :value="a.id">{{ a.name }}</option>
          </select>
        </div>

        <label class="ce-check">
          <input v-model="includeDescription" type="checkbox" />
          <span>
            {{ t('views.crm.escalate.includeDescription') }}
            <em class="ce-check-hint">{{ t('views.crm.escalate.includeDescriptionHint') }}</em>
          </span>
        </label>

        <div v-if="errorMsg" class="ce-error">{{ errorMsg }}</div>

        <!-- Result block: the created issue and anything that was skipped or failed belong
             together — a warning shown apart from the code is a warning nobody reads. -->
        <div v-if="createdCode" class="ce-result">
          <div class="ce-done">
            {{ t('views.crm.escalate.created') }}
            <a class="ce-code" href="#" @click.prevent="openCreated">{{ createdCode }}</a>
          </div>
          <div v-for="(w, i) in warnings" :key="i" class="ce-warn">
            <svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" v-html="actionIcon('octagon-alert')"></svg>
            <span>{{ w }}</span>
          </div>
        </div>
      </div>

      <div class="ce-footer">
        <button class="btn btn-text" @click="requestClose">{{ createdCode ? t('common.close') : t('common.cancel') }}</button>
        <button v-if="!createdCode" class="btn btn-primary" :disabled="!targetProjectId || !title.trim() || saving" @click="submit">
          <span v-if="saving" class="btn-spin"></span>
          {{ t('views.crm.escalate.submit') }}
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useIssueStore } from '@/stores/issueStore'
import type { Issue } from '@/types/issue'
import ProjectPicker from '@/components/ProjectPicker.vue'
import { useModalDismiss } from '@/composables/useModalDismiss'
import { actionIcon } from '@/utils/uiIcons'

const props = defineProps<{ issue: Issue }>()
const emit = defineEmits<{ close: [] }>()

// Every close path (ESC, overlay, ✕, Cancel) goes through requestClose, as the composable asks.
const { zIndex, requestClose } = useModalDismiss({ onClose: () => emit('close') })
const { t } = useI18n()
const issueStore = useIssueStore()
const router = useRouter()

// A ticket cannot be escalated into another CRM project — that is the server rule too.
const targetProjects = computed(() => issueStore.userProjects.filter(p => p.template !== 'crm'))

const targetProjectId = ref('')
const title = ref(props.issue.title || '')
const assigneeId = ref('')
// Off by default: the ticket body is free text an agent typed, and it regularly names the caller
// and their number. Copying it is a decision, not a default.
const includeDescription = ref(false)
const saving = ref(false)
// One key per dialog, so a retry after a timeout replays the first answer rather than minting a
// second development issue (idempotencyMiddleware caches the response for 24h).
const idempotencyKey = crypto.randomUUID()
const errorMsg = ref('')
const warnings = ref<string[]>([])
const createdCode = ref('')

const candidates = computed(() =>
  targetProjectId.value ? issueStore.getAssigneesForProject(targetProjectId.value) : [],
)

const submit = async () => {
  // createdCode guards a second submit: the button is gone once the result is shown, and this
  // stops a queued click from getting past it.
  if (!targetProjectId.value || saving.value || createdCode.value) return
  saving.value = true
  errorMsg.value = ''
  try {
    const res = await issueStore.escalateTicket(props.issue.projectId, props.issue.id, {
      targetProjectId: targetProjectId.value,
      title: title.value.trim(),
      assigneeId: assigneeId.value || undefined,
      includeDescription: includeDescription.value,
    }, idempotencyKey)
    createdCode.value = res?.issue?.code || ''
    warnings.value = res?.warnings || []
  } catch (e: any) {
    errorMsg.value = e?.message || t('views.crm.escalate.error')
  } finally {
    saving.value = false
  }
}

const openCreated = () => {
  if (!createdCode.value) return
  emit('close')
  router.push(`/issue/${createdCode.value}`)
}
</script>

<style scoped lang="scss">
.ce-overlay { padding: var(--space-8); }

.ce-content {
  background: var(--neutral-0);
  border-radius: var(--radius-lg);
  width: 100%;
  max-width: 480px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ce-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--neutral-100);
}

.ce-title {
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--neutral-800);
  margin: 0;
}

.ce-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
}

.ce-note {
  margin: 0;
  font-size: var(--text-xs);
  color: var(--neutral-500);
}

.ce-field {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.ce-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--neutral-500);
}

.ce-input {
  height: 32px;
  box-sizing: border-box;
  padding: 0 var(--space-2);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  font-size: var(--text-sm);
  color: var(--neutral-800);

  &:focus {
    outline: none;
    border-color: var(--primary-400);
  }
}

.ce-error {
  font-size: var(--text-xs);
  color: var(--danger-dark);
}

.ce-check {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  font-size: var(--text-sm);
  color: var(--neutral-800);
  cursor: pointer;
}

.ce-check-hint {
  display: block;
  font-size: var(--text-xs);
  font-style: normal;
  color: var(--neutral-500);
}

.ce-result {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-md);
  background: var(--neutral-25);
}

.ce-warn {
  display: flex;
  align-items: flex-start;
  gap: var(--space-1);
  font-size: var(--text-xs);
  color: var(--warning-dark);
}

.ce-warn svg { flex-shrink: 0; margin-top: 1px; }

.ce-done {
  font-size: var(--text-sm);
  color: var(--neutral-800);
}

.ce-code {
  font-weight: 600;
  color: var(--primary-600);
  text-decoration: none;

  &:hover { text-decoration: underline; }
}

.ce-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--space-2);
  padding: var(--space-3) var(--space-4);
  border-top: 1px solid var(--neutral-100);
}
</style>
