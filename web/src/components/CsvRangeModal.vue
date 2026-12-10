<template>
  <!-- 감사 로그 패널(z-1100) 위에서도 열리므로 z-1200 유지. -->
  <BaseModal
    teleport
    :title="t('views.orgSettings.csvRangeTitle')"
    :closable="!busy"
    @close="emit('close')"
  >
    <p class="m-0 mb-3 text-xs text-neutral-500">{{ t('views.orgSettings.csvRangeHint', { max: CSV_MAX_ROWS }) }}</p>
    <!-- The shared control: four modes (after/before/on/between) plus presets and an all-time chip -->
    <DateRangeControl v-model:after="after" v-model:before="before" allow-clear />

    <!-- The activity CSV carries names and IP addresses, so the download needs a reason on record. -->
    <label class="block text-xs font-semibold text-neutral-600 mt-4 mb-1">{{ t('privacy.reasonLabel') }}</label>
    <textarea v-model="reason" class="field w-full" rows="2" :maxlength="500" :placeholder="t('privacy.reasonPlaceholder')"></textarea>
    <p class="m-0 mt-1 text-xs text-neutral-500">{{ t('privacy.reasonHint') }}</p>

    <template #footer="{ close }">
      <button type="button" class="btn btn-text" @click="close()">{{ t('common.cancel') }}</button>
      <button type="button" class="btn btn-primary" :disabled="busy || !reasonValid" @click="confirm">
        <span v-if="busy" class="btn-spin"></span>{{ t('views.orgSettings.csvDownload') }}
      </button>
    </template>
  </BaseModal>
</template>

<script setup lang="ts">
// The date-range popup for activity CSVs, shared by org settings and user management.
// DateRangeControl picks a half-open range across its four modes; on confirm it's converted to an ISO range and handed over.
import { ref, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { CSV_MAX_ROWS, type CsvRange } from '@/utils/csv'
import { presetHalfOpen, halfOpenToIso } from '@/utils/dateRange'
import BaseModal from '@/components/BaseModal.vue'
import DateRangeControl from '@/components/DateRangeControl.vue'

const props = defineProps<{ busy?: boolean }>()
const emit = defineEmits<{ close: []; confirm: [range: CsvRange] }>()

const { t } = useI18n()

// Half-open [after, before) — the last 30 days by default. Both empty means all time.
const seed = presetHalfOpen('last30')
const after = ref(seed.after)
const before = ref(seed.before)

// Mandatory download reason — the server rejects an empty one, so the button disables first.
const reason = ref('')
const reasonValid = computed(() => reason.value.trim().length >= 2)

function confirm() {
  if (props.busy || !reasonValid.value) return
  const { since, until } = halfOpenToIso(after.value, before.value)
  const suffix = after.value || before.value ? `${after.value || 'x'}_${before.value || 'x'}` : 'all'
  emit('confirm', { since, until, suffix, reason: reason.value.trim() })
}
</script>
