<!--
  The agent is blocked and needs an answer — in every surface that shows a conversation.

  Written once because it is one decision. The issue work dialog and the 빠른 대화 palette each had
  their own copy, and each fix landed in one of them: the question UI (AskUserQuestion) went into the
  dialog only, so the palette drew 허용/거부 over a prompt whose whole point was its choices; the
  palette meanwhile kept its own, older answering path. Both surfaces read the same requests out of
  `agentSessionStore`, so the box that draws them belongs there too.

  What it owns: the picks for a question, the answer call, and the states a prompt can be in that
  take the buttons away (expired, answerable only at the target computer). What it does not own is
  *which* requests to show — a surface decides that, because a prompt raised by an issue work
  session does not belong in the palette.
-->
<template>
  <!-- One question or approval at a time behind tabs (IST-40). Stacked cards grew the surface past its
       own height; tabs keep it one card tall and show how many are waiting at a glance. A single
       AskUserQuestion call carrying several questions gets a tab per question too (IST-63). -->
  <div v-if="requests.length" class="apb-list">
    <div v-if="slots.length > 1" class="apb-tabs" role="tablist">
      <span class="apb-count">{{ t('agent.live.pendingCount', { n: slots.length }) }}</span>
      <button
        v-for="(slot, si) in slots"
        :key="slot.key"
        type="button"
        role="tab"
        class="apb-tab"
        :class="{
          'is-active': si === activeIndex,
          'is-q': slot.qi !== null,
          'is-done': slot.qi !== null && !!picked(slot.req, slot.qi).trim(),
        }"
        :aria-selected="si === activeIndex"
        :title="tabTitle(slot)"
        @click="activeKey = slot.key"
      >
        <span class="apb-tab-num">
          <svg
            v-if="slot.qi !== null && picked(slot.req, slot.qi).trim()"
            viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor"
            stroke-width="3" stroke-linecap="round" stroke-linejoin="round"
            v-html="actionIcon('check')"
          />
          <template v-else>{{ si + 1 }}</template>
        </span>
        <span class="apb-tab-label">{{ tabLabel(slot) }}</span>
      </button>
    </div>
    <div class="apb-cards">
      <div
        v-for="(req, i) in requests"
        v-show="req === activeSlot?.req"
        :key="keyOf(req, i)"
        class="apb"
        role="tabpanel"
      >
        <!-- The agent putting a question to the user, not asking to run something. Same blocking
             channel, so it lives in the same place, but it is answered by picking per question rather
             than by allowing or denying a call. -->
        <template v-if="req.params?.questions?.length">
          <div class="apb-head">
            <span class="apb-badge apb-badge-q">{{ t('agent.live.questionTitle') }}</span>
          </div>
          <div
            v-for="(q, qi) in req.params.questions"
            v-show="activeSlot?.qi === qi"
            :key="qi"
            class="apb-q"
          >
            <p class="apb-q-text">{{ q.question }}</p>
            <!-- A numbered list: the whole row picks, and the description is always on screen
                 (a tooltip never shows on touch). -->
            <div class="apb-q-opts">
              <button
                v-for="(opt, oi) in q.options || []"
                :key="opt.label"
                type="button"
                class="apb-q-opt"
                :class="{ 'is-picked': picked(req, qi) === opt.label }"
                :aria-pressed="picked(req, qi) === opt.label"
                :disabled="answering"
                @click="pickOption(req, qi, opt.label)"
              >
                <span
                  class="apb-q-num"
                  :class="picked(req, qi) === opt.label ? 'bg-primary-600 text-white' : ''"
                >{{ oi + 1 }}</span>
                <span class="apb-q-body">
                  <span class="apb-q-label">{{ opt.label }}</span>
                  <span v-if="opt.description" class="apb-q-desc">{{ opt.description }}</span>
                </span>
              </button>
            </div>
            <!-- Free entry alongside the offered choices — the answer the agent did not think to list. -->
            <input
              class="apb-q-free"
              :value="picked(req, qi)"
              :placeholder="t('agent.live.questionFree')"
              :disabled="answering"
              @input="pick(req, qi, ($event.target as HTMLInputElement).value)"
              @keydown.enter.prevent="batch ? onBatchEnter() : answerQuestions(req)"
            />
          </div>
          <!-- With several questions waiting they go out together from the bar below the cards. -->
          <div v-if="!batch" class="apb-actions">
            <button
              type="button"
              class="btn apb-btn btn-primary"
              :disabled="answering || !allAnswered(req)"
              @click="answerQuestions(req)"
            >{{ t('agent.live.questionSend') }}</button>
          </div>
        </template>
        <template v-else>
          <div class="apb-head">
            <span class="apb-badge">{{ t('agent.live.askTitle') }}</span>
            <span class="apb-tool">{{ req.params?.toolCall?.title || t('agent.live.askFallback') }}</span>
            <!-- 만료됨 / 대상 컴퓨터에서 확인 필요: both say the box cannot be answered from here, and
                 both replace the buttons rather than sitting beside them. -->
            <span v-if="isExpired(req, now)" class="apb-badge apb-badge-closed">
              {{ t('agent.live.askExpired') }}
            </span>
            <span v-else-if="isNativeOnly(req)" class="apb-badge apb-badge-closed">
              {{ t('agent.live.askNativeOnly') }}
            </span>
          </div>
          <!-- The command itself, not just its name: approving `Bash` without seeing what it runs is
               not a decision, it is a guess. -->
          <pre v-if="askDiff(req)" class="apb-detail">{{ askDiff(req) }}</pre>
          <pre v-else-if="askInput(req)" class="apb-detail">{{ askInput(req) }}</pre>
          <!-- Design §8's last line. No approve button at all — not a disabled one: the decision belongs
               to the target computer's own dialog, and the app refuses a remote answer with
               `native_confirm_required` whatever this screen draws. -->
          <p v-if="isExpired(req, now)" class="apb-note">{{ t('agent.live.askExpiredHint') }}</p>
          <p v-else-if="isNativeOnly(req)" class="apb-note">{{ t('agent.live.askNativeOnly') }}</p>
          <template v-else>
            <div class="apb-actions">
              <button
                v-for="opt in req.params?.options || []"
                :key="opt.optionId"
                type="button"
                class="btn apb-btn"
                :class="btnClass(opt.kind)"
                :disabled="answering"
                @click="answerPermission(req, opt.optionId)"
              >{{ opt.name }}</button>
            </div>
            <!-- The answer left this browser; the prompt is settled only when the target says so
                 (design §8: 전달 확인은 승인 표시가 아니다). `pending` is the weaker case still — the
                 envelope is queued and the target has not fetched it — and it leaves the buttons live,
                 because answering again is exactly the right thing to do. -->
            <p v-if="sendStateOf(req) === 'pending'" class="apb-note">{{ t('agent.relay.pending') }}</p>
            <p v-else-if="sendStateOf(req) === 'sent'" class="apb-note">{{ t('agent.live.askSent') }}</p>
          </template>
        </template>
      </div>
    </div>
    <!-- Walked like a form: 다음 질문 until the last question, which carries the one submit. -->
    <div v-if="batch" class="apb-batch">
      <button
        v-if="nextQuestion"
        type="button"
        class="btn apb-btn btn-primary"
        @click="activeKey = nextQuestion.key"
      >{{ t('agent.live.nextQuestion') }}</button>
      <button
        v-else
        type="button"
        class="btn apb-btn btn-primary"
        :disabled="answering || answeredCount < questionSlots.length"
        @click="answerAll"
      >{{ t('agent.live.answerAll') }}</button>
      <span class="apb-batch-count">
        {{ t('agent.live.answeredCount', { done: answeredCount, total: questionSlots.length }) }}
      </span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAgentSessionStore, type PermissionRequest } from '@/stores/agentSessionStore'
import { askDiff, askInput, isExpired, isNativeOnly } from '@/utils/agentPermission'
import { agentErrorMessage } from '@/utils/agentErrorMessage'
import { actionIcon } from '@/utils/uiIcons'

const props = defineProps<{ requests: PermissionRequest[] }>()
/** Answering failed. The surface owns where an error line goes, so it is handed back rather than
 *  drawn here. */
const emit = defineEmits<{ (e: 'error', message: string): void }>()

const { t } = useI18n()
const sessionStore = useAgentSessionStore()

// Expiry is compared against a ticking clock, not `Date.now()` read in the template: that would be
// evaluated once and never again, so a prompt expiring while the box is open would keep its buttons.
// The ticker runs only while there is something to expire.
const now = ref(Date.now())
let tick = 0
watch(
  () => props.requests.length,
  (count) => {
    if (count && !tick) {
      tick = window.setInterval(() => (now.value = Date.now()), 1000)
    } else if (!count && tick) {
      window.clearInterval(tick)
      tick = 0
    }
  },
  { immediate: true },
)
onBeforeUnmount(() => window.clearInterval(tick))

const answering = ref(false)

/** Requests carry an opaque id; the index is the fallback for a shell that answers without one. */
function keyOf(req: PermissionRequest, i: number): string {
  return String(req.requestId ?? '') || `i${i}`
}

/** One tab: an approval request, or one question of a question request (`qi` is its index). */
interface Slot { key: string; req: PermissionRequest; qi: number | null }

// A question request spreads into one tab per question (IST-63) — one AskUserQuestion call with
// four questions stacked them in a single card that scrolled.
const slots = computed<Slot[]>(() =>
  props.requests.flatMap((req, i): Slot[] => {
    const key = keyOf(req, i)
    const qs = req.params?.questions
    return qs?.length
      ? qs.map((_, qi) => ({ key: `${key}#${qi}`, req, qi }))
      : [{ key, req, qi: null }]
  }),
)

// The tab on screen, held by key so it stays put when an earlier prompt is answered or a new one
// arrives — a new prompt only adds a tab, it never pulls the user off the one they are on.
// A prompt that has gone falls back to the oldest one still waiting.
const activeKey = ref('')
const activeIndex = computed(() => {
  const i = slots.value.findIndex((s) => s.key === activeKey.value)
  return i < 0 ? 0 : i
})
const activeSlot = computed<Slot | undefined>(() => slots.value[activeIndex.value])

// Several questions waiting are answered together (IST-40): one button sends every one of them,
// so the user picks across tabs first. Approval prompts stay one decision each.
const questionSlots = computed(() => slots.value.filter((s) => s.qi !== null))
const questionRequests = computed(() => props.requests.filter((r) => r.params?.questions?.length))
const batch = computed(() => questionSlots.value.length > 1)
/** The next question after the tab on screen, in tab order; none means this is the last one. */
const nextQuestion = computed(() =>
  slots.value.find((s, i) => i > activeIndex.value && s.qi !== null),
)
const answeredCount = computed(
  () => questionSlots.value.filter((s) => !!picked(s.req, s.qi as number).trim()).length,
)

/** The tab names the topic — the question's own short header, else the start of its text. */
function tabLabel(slot: Slot): string {
  const q = slot.qi !== null ? slot.req.params?.questions?.[slot.qi] : undefined
  if (q) return q.header?.trim() || clip(q.question, 12)
  const req = slot.req
  return req.params?.toolName || clip(req.params?.toolCall?.title || t('agent.live.askTab'), 14)
}
function tabTitle(slot: Slot): string {
  const q = slot.qi !== null ? slot.req.params?.questions?.[slot.qi] : undefined
  return q ? q.question : slot.req.params?.toolCall?.title || ''
}
function clip(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n)}…` : text
}

/** Enter in a free-entry box: send everything once all are answered, else go to the next gap. */
function onBatchEnter() {
  if (answeredCount.value === questionSlots.value.length) {
    void answerAll()
    return
  }
  const open = (s: Slot) => !picked(s.req, s.qi as number).trim()
  const next =
    questionSlots.value.find((s) => slots.value.indexOf(s) > activeIndex.value && open(s)) ||
    questionSlots.value.find(open)
  if (next) activeKey.value = next.key
}

// Picks per question, keyed by request and question index. Held here rather than in the store
// because they are worth nothing once the request is answered and gone.
const picks = ref<Record<string, string>>({})
const pickKey = (req: PermissionRequest, qi: number) => `${String(req.requestId)}:${qi}`
function picked(req: PermissionRequest, qi: number): string {
  return picks.value[pickKey(req, qi)] ?? ''
}
function pick(req: PermissionRequest, qi: number, label: string) {
  picks.value = { ...picks.value, [pickKey(req, qi)]: label }
}
/** Picking a listed choice moves on to the next question; typed answers stay put. */
function pickOption(req: PermissionRequest, qi: number, label: string) {
  pick(req, qi, label)
  if (batch.value && nextQuestion.value) activeKey.value = nextQuestion.value.key
}
/** Every question needs an answer — the tool returns them as one map. */
function allAnswered(req: PermissionRequest): boolean {
  return (req.params?.questions || []).every((_, qi) => !!picked(req, qi).trim())
}

/** Question text → pick, the one map the tool hands back to the model. */
function answersOf(req: PermissionRequest): Record<string, string> {
  const answers: Record<string, string> = {}
  ;(req.params?.questions || []).forEach((q, qi) => {
    answers[q.question] = picked(req, qi).trim()
  })
  return answers
}
/** Drops one request's picks only — the other tabs keep theirs. */
function clearPicks(req: PermissionRequest) {
  const prefix = `${String(req.requestId)}:`
  picks.value = Object.fromEntries(Object.entries(picks.value).filter(([k]) => !k.startsWith(prefix)))
}

async function answerQuestions(req: PermissionRequest) {
  if (!allAnswered(req) || answering.value) return
  answering.value = true
  try {
    // Allowing the call with the picks written into it is how the tool hands them to the model.
    await sessionStore.respondPermission(req, 'allow', answersOf(req))
    clearPicks(req)
  } catch (e) {
    emit('error', agentErrorMessage(e))
  } finally {
    answering.value = false
  }
}

/** Sends each question's answer in turn; stops at the first refusal so nothing is skipped silently. */
async function answerAll() {
  if (answering.value || answeredCount.value < questionSlots.value.length) return
  answering.value = true
  try {
    for (const req of [...questionRequests.value]) {
      await sessionStore.respondPermission(req, 'allow', answersOf(req))
      clearPicks(req)
    }
  } catch (e) {
    emit('error', agentErrorMessage(e))
  } finally {
    answering.value = false
  }
}

async function answerPermission(req: PermissionRequest, optionId: string) {
  answering.value = true
  try {
    await sessionStore.respondPermission(req, optionId)
  } catch (e) {
    emit('error', agentErrorMessage(e))
  } finally {
    answering.value = false
  }
}

/** Whether this browser's answer is on its way, and how far it got. See the store. */
function sendStateOf(req: PermissionRequest): 'sent' | 'pending' | '' {
  return sessionStore.permissionSendState(req.sessionId, req.requestId)
}

function btnClass(kind?: string): string {
  if (kind === 'reject_once' || kind === 'reject_always') return 'apb-btn-reject'
  if (kind === 'allow_always') return 'apb-btn-plain'
  return 'btn-primary'
}
</script>

<style lang="scss" scoped>
/* Capped so the conversation and the input keep their room however many prompts pile up, and
   shrinkable so a dialog dragged small still fits. The surface's other rows must not shrink. */
.apb-list {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 40vh;
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
/* Only a single tall card can still overflow now — a question with many options. */
.apb-cards { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.apb-tabs { flex-shrink: 0; display: flex; flex-wrap: wrap; align-items: center; gap: var(--space-1); }
.apb-count { font-size: var(--text-xs); font-weight: 600; color: var(--neutral-700); margin-right: var(--space-1); }
.apb-tab {
  display: inline-flex; align-items: center; gap: 4px;
  padding: 2px 8px 2px 3px;
  font-size: var(--text-xs);
  color: var(--neutral-700);
  background: var(--neutral-50);
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-full);
  cursor: pointer;
  &:hover { background: var(--neutral-100); }
  &.is-active { background: var(--primary-50); border-color: var(--primary-300); color: var(--primary-700); font-weight: 600; }
}
.apb-tab-num {
  min-width: 16px; height: 16px; padding: 0 4px;
  display: inline-flex; align-items: center; justify-content: center;
  font-size: var(--text-xxs); font-weight: 700;
  border-radius: var(--radius-full);
  background: var(--primary-100); color: var(--primary-700);
}
.apb-tab.is-q .apb-tab-num { background: var(--info-light); color: var(--info-dark); }
.apb-tab.is-done .apb-tab-num { background: var(--success-light); color: var(--success-dark); }
.apb-tab-label { max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.apb-batch { flex-shrink: 0; display: flex; align-items: center; gap: var(--space-2); }
.apb-batch-count { font-size: var(--text-xs); color: var(--neutral-600); }
.apb {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--primary-200, var(--primary-100));
  border-radius: var(--radius-md);
  background: var(--primary-50);
}
.apb-head { display: flex; align-items: baseline; gap: var(--space-2); }
.apb-badge {
  flex: 0 0 auto;
  font-size: var(--text-xxs);
  font-weight: 700;
  padding: 1px 6px;
  border-radius: var(--radius-full);
  background: var(--primary-600);
  color: var(--neutral-0);
}
.apb-badge-q { background: var(--info-light); color: var(--info-dark); }
/* RLY-4-7 — a prompt this browser cannot answer. Neutral rather than the primary badge: it is a
   statement about where the decision lives, not a call to action. */
.apb-badge-closed { background: var(--neutral-200); color: var(--neutral-700); }
.apb-note { margin: 0; font-size: var(--text-xs); color: var(--neutral-600); }
.apb-tool {
  font-size: var(--text-sm);
  font-weight: 500;
  color: var(--neutral-900);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.apb-detail {
  margin: 0;
  padding: var(--space-2);
  max-height: 180px;
  overflow: auto;
  background: var(--neutral-0);
  border: 1px solid var(--neutral-100);
  border-radius: var(--radius-sm);
  font-family: 'JetBrains Mono', ui-monospace, monospace;
  font-size: var(--text-xxs);
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-all;
}
.apb-q { margin-top: var(--space-2); }
.apb-q-text { margin: 0 0 var(--space-2); font-size: var(--text-sm); font-weight: 600; color: var(--neutral-900); }
.apb-q-free {
  margin-top: var(--space-2);
  width: 100%;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--neutral-200);
  border-radius: var(--radius-md);
  background: var(--neutral-0);
  color: var(--neutral-900);
  font-size: var(--text-xs);
}
.apb-actions { display: flex; gap: var(--space-2); flex-wrap: wrap; }
.apb-q-opts { display: flex; flex-direction: column; gap: 2px; }
.apb-q-opt {
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  width: 100%;
  padding: 6px var(--space-2);
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--neutral-900);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.apb-q-opt:hover:not(:disabled) { background: var(--neutral-0); }
.apb-q-opt:focus-visible { outline: none; box-shadow: var(--focus-ring); }
.apb-q-opt.is-picked { background: var(--neutral-0); border-color: var(--primary-500); }
.apb-q-opt:disabled { cursor: default; opacity: 0.6; }
.apb-q-num {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-full);
  background: var(--primary-100);
  color: var(--primary-700);
  font-size: var(--text-xs);
  font-weight: 600;
}
:global([data-theme="dark"] .apb-q-num:not(.text-white)) { color: var(--primary-300); }
.apb-q-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.apb-q-label { font-size: var(--text-sm); font-weight: 600; line-height: 20px; }
.apb-q-desc {
  font-size: var(--text-xs);
  line-height: 1.5;
  color: var(--neutral-600);
  overflow-wrap: anywhere;
}
.apb-btn { height: 28px; padding: 0 14px; }
.apb-btn-plain {
  background: var(--neutral-0);
  color: var(--primary-700);
  border-color: var(--primary-200, var(--primary-100));
}
.apb-btn-reject { background: var(--neutral-0); color: var(--danger-dark); border-color: transparent; }
</style>
