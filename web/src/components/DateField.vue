<template>
  <Datepicker
    v-model="model"
    :model-type="modelType"
    :formats="{ input: format, preview: format }"
    :time-config="{ enableTimePicker: false, enableSeconds: false }"
    :auto-apply="true"
    :input-attrs="{ clearable, hideInputIcon: false, required }"
    :action-row="{ showSelect: false, showCancel: false, showNow: false, showPreview: false }"
    :ui="{ input: compact ? 'df-input df-input--compact' : 'df-input', menu: 'df-menu' }"
    :min-date="minDate as any"
    :max-date="maxDate as any"
    :disabled="disabled"
    :placeholder="placeholder"
    :locale="dpLocale"
    :year-range="[2000, 2099]"
    :teleport="true"
    week-start="0"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { VueDatePicker as Datepicker } from '@vuepic/vue-datepicker'
import { ko, enUS, ja } from 'date-fns/locale'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()

const dpLocale = computed(() => {
  const l = String(locale.value).toLowerCase()
  if (l.startsWith('ko')) return ko
  if (l.startsWith('ja')) return ja
  return enUS
})

const model = defineModel<string | null | undefined>()

withDefaults(
  defineProps<{
    modelType?: string
    format?: string
    clearable?: boolean
    minDate?: string | Date | null
    maxDate?: string | Date | null
    disabled?: boolean
    placeholder?: string
    compact?: boolean
    required?: boolean
  }>(),
  {
    modelType: 'yyyy-MM-dd',
    format: 'yyyy-MM-dd',
    clearable: true,
    minDate: null,
    maxDate: null,
    disabled: false,
    placeholder: '',
    compact: false,
    required: false,
  },
)
</script>
