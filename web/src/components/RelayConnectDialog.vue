<template>
  <BaseModal :title="t('agent.relay.title')" width="440px" :closable="!store.running" @close="emit('close')">
    <div class="flex flex-col gap-4 p-5">
      <!-- Once connected the body is replaced, not appended to (IST-94). The code and fingerprints
           were only ever for the comparison, which is over; left on screen they read as a step
           still waiting for the user. -->
      <template v-if="store.connected">
        <div class="flex flex-col items-center gap-2 py-5 px-4 rounded-md bg-neutral-25 text-center" data-test="relay-connected">
          <span class="flex items-center justify-center w-10 h-10 rounded-full bg-success-light text-success text-xl font-bold" aria-hidden="true">✓</span>
          <strong class="text-base text-neutral-900">{{ t('agent.relay.connectedTitle') }}</strong>
          <p class="m-0 text-sm text-neutral-600">{{ t('agent.relay.connectedBody') }}</p>
        </div>
        <dl class="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
          <dt class="text-neutral-500">{{ t('agent.relay.connectedComputer') }}</dt>
          <dd class="m-0 text-neutral-900">{{ deviceName || t('agent.relay.connectedThisComputer') }}</dd>
          <dt class="text-neutral-500">{{ t('agent.relay.connectedMethod') }}</dt>
          <dd class="m-0 text-neutral-900">{{ t('agent.relay.connectedMethodDirect') }}</dd>
        </dl>
        <p class="m-0 text-sm text-neutral-700">{{ t('agent.relay.connectedNext') }}</p>
        <!-- The ids, for whoever is asked "which device is it" — small, because nobody acts on them. -->
        <p v-if="store.paired" class="m-0 text-xs text-neutral-500 font-mono">
          {{ t('agent.relay.connectedAs', { device: store.paired.deviceId, port: store.paired.loopbackPort }) }}
        </p>
      </template>

      <template v-else>
        <p class="m-0 text-sm text-neutral-600">{{ t('agent.relay.intro') }}</p>

        <!-- Connected while this dialog was open, and not any more: say that, rather than falling back
             to the code of a comparison that already finished. -->
        <div v-if="lost" class="flex flex-col gap-2 p-4 rounded-md border border-solid border-warning" data-test="relay-lost">
          <p class="m-0 text-sm font-bold text-neutral-900">{{ t('agent.relay.lostTitle') }}</p>
          <p class="m-0 text-sm text-neutral-700">{{ t('agent.relay.lostBody') }}</p>
        </div>

        <!-- The code, and the one instruction that makes it worth anything. Design §7.2: the user
             compares this with the app's own window, which is the trusted surface.

             Since RLY-4-4 (condition C3) neither screen was handed this number by the server — both
             derive it from the two public keys, so two matching numbers mean neither key was
             substituted. The fingerprints under it say *which* key differs when they do not match,
             which a bare mismatch cannot. -->
        <div v-if="store.confirmCode && (store.running || store.failure)" class="flex flex-col items-center gap-2 py-4 rounded-md bg-neutral-25" data-test="relay-code">
          <span class="text-xs text-neutral-500">{{ t('agent.relay.confirmCode') }}</span>
          <strong class="text-2xl tracking-[0.3em] font-bold text-neutral-900">{{ store.confirmCode }}</strong>
          <span class="text-sm text-neutral-600">{{ t('agent.relay.compare') }}</span>
          <div v-if="store.browserFingerprint" class="flex gap-4 text-xs text-neutral-500 font-mono">
            <span>{{ t('agent.relay.browserFingerprint') }} {{ store.browserFingerprint }}</span>
            <span v-if="store.deviceFingerprint">
              {{ t('agent.relay.deviceFingerprint') }} {{ store.deviceFingerprint }}
            </span>
          </div>
        </div>

        <!-- RLY-4-11. The question that authorises the registration. Until it is answered the server
             holds a proposal and nothing else — no device, no token — so "취소" here is not an undo,
             it is a registration that never happened. The device name and key id are shown with the
             code because they are what tells two proposals apart when more than one arrives. -->
        <div v-if="store.candidate" class="flex flex-col gap-3 p-4 rounded-md border border-warning">
          <p class="m-0 text-sm font-bold text-neutral-900">{{ t('agent.relay.confirmTitle') }}</p>
          <p class="m-0 text-sm text-neutral-700">{{ t('agent.relay.confirmBody') }}</p>
          <dl class="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-neutral-600">
            <dt>{{ t('agent.relay.candidateName') }}</dt>
            <dd class="m-0">{{ store.candidate.proposal.deviceName || '—' }}</dd>
            <dt>{{ t('agent.relay.candidateKey') }}</dt>
            <dd class="m-0 font-mono">{{ store.candidate.deviceFingerprint }}</dd>
          </dl>
          <!-- No "같습니다 · 등록" here (RLY-5-33). Both screens show the same number, and the person
               compares them once — on the app's window, which is the side that proves the computer is
               theirs. Asking again here checked nothing and made the comparison look like two
               decisions. Refusing stays, because a mismatch has to be stoppable from whichever screen
               the user is looking at. -->
          <p class="m-0 flex items-center gap-2 text-sm text-neutral-600" data-test="await-app">
            <span class="relay-await-dot" aria-hidden="true"></span>
            {{ t('agent.relay.awaitApp') }}
          </p>
          <div class="flex gap-2">
            <button type="button" class="btn btn-sm btn-ghost" @click="store.rejectCandidate()">
              {{ t('agent.relay.confirmNo') }}
            </button>
          </div>
        </div>

        <label class="flex items-start gap-2 text-sm text-neutral-700">
          <input v-model="remember" type="checkbox" :disabled="store.running" class="mt-0.5" />
          <span>
            {{ t('agent.relay.remember') }}
            <span class="block text-xs text-neutral-500">{{ t('agent.relay.rememberHint') }}</span>
          </span>
        </label>

        <LoadingInline v-if="store.running" block :label="stepLabel" />

        <p v-if="store.step === 'confirming'" class="m-0 text-xs text-neutral-500">
          {{ t('agent.relay.appHint') }}
        </p>

        <p v-if="store.failure" class="m-0 text-sm text-danger" data-test="relay-failure">{{ failureMessage }}</p>
      </template>
    </div>

    <template #footer="{ close }">
      <button type="button" class="btn btn-sm btn-ghost" :disabled="store.running" @click="close()">
        {{ t('agent.relay.close') }}
      </button>
      <button
        v-if="!store.connected"
        type="button"
        class="btn btn-sm btn-primary"
        :disabled="store.running"
        @click="start"
      >
        {{ store.failure || lost ? t('agent.relay.retry') : t('agent.relay.start') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// "이 컴퓨터 연결" (RLY-2-4, design §6). The dialog holds nothing but the checkbox: the flow, its
// step and its refusal all live in `relayPairingStore`, so closing this window mid-pairing does
// not cancel anything and reopening it shows where the registration got to.
//
// Every refusal is shown rather than retried automatically. Design §6's last paragraph asks for
// the reason and a way to try again — a browser that blocks loopback, an app that is not running
// and a code the user never confirmed are three different problems, and only the user can tell
// which one is on screen.
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import BaseModal from '@/components/BaseModal.vue'
import LoadingInline from '@/components/LoadingInline.vue'
import { useRelayPairingStore } from '@/stores/relayPairingStore'

const emit = defineEmits<{ (e: 'close'): void }>()

const { t, te } = useI18n()
const store = useRelayPairingStore()

const remember = ref(true)

// Whether this dialog has seen a connection. Local on purpose: it only decides which body to draw,
// and a dialog opened on a disconnected browser has nothing to report as "lost".
const wasConnected = ref(store.connected)
watch(
  () => store.connected,
  (now) => {
    if (now) wasConnected.value = true
  },
)
const lost = computed(() => wasConnected.value && !store.connected && !store.running && !store.failure)

// The app's own name for the computer, from the proposal that was approved. The store drops the
// candidate when the run ends, so the name is kept here for the connected body.
const deviceName = ref('')
watch(
  () => store.candidate,
  (next) => {
    if (next?.proposal.deviceName) deviceName.value = next.proposal.deviceName
  },
)

const stepLabel = computed(() =>
  store.step ? t(`agent.relay.step.${store.step}`) : t('agent.relay.step.checking'),
)

const failureMessage = computed(() => {
  const failure = store.failure
  if (!failure) return ''
  // `reason` is only ever read by the `SERVER` string, which is the catch-all: everything that did
  // not arrive with a code of its own lands there, and without the underlying message it said
  // "연결에 실패했습니다" and nothing else — nothing to act on and nothing to report.
  // `RelayError` carries an i18n key as its message by design (`crypto/keys.ts`: "the message is
  // the i18n key the screen shows"), and the store folds anything without a pairing code of its own
  // into `SERVER`. Untranslated, that reached the user as the literal string
  // `agent.relay.unsupportedEnvironment`.
  const reason =
    failure.message.startsWith('agent.') && te(failure.message) ? t(failure.message) : failure.message
  const text = t(`agent.relay.error.${failure.code}`, { ...failure.detail, reason })
  // "no crypto here" is the one refusal whose cause is invisible in the sentence: it depends on the
  // address the page is open at, which the user is not looking at while reading a dialog. Say both
  // facts that decide it.
  const env =
    failure.message === 'agent.relay.unsupportedEnvironment'
      ? t(
          window.isSecureContext
            ? 'agent.relay.errorEnvironmentSecure'
            : 'agent.relay.errorEnvironmentInsecure',
          { origin: window.location.origin },
        )
      : ''
  // The raw step name, not its sentence: this half is for telling one failure from another.
  const step = store.failedStep ? t('agent.relay.errorStep', { step: store.failedStep }) : ''
  return text + env + step
})

async function start() {
  await store.connect({ remember: remember.value })
}
</script>

<style scoped>
/* A quiet pulse, so "waiting" reads as something still happening rather than a stalled screen. */
.relay-await-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-full);
  background: var(--primary-500);
  animation: relayAwait 1.4s ease-in-out infinite;
}
@keyframes relayAwait { 0%, 100% { opacity: 0.35 } 50% { opacity: 1 } }
</style>
