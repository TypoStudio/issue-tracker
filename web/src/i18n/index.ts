// Phase 9-1: vue-i18n initialization
// Priority: localStorage['locale'] → user.locale (setLocale called from authStore) → navigator.language → 'ko'

import { createI18n } from 'vue-i18n'
import ko from './locales/ko.json'
import en from './locales/en.json'

export type SupportedLocale = 'ko' | 'en'

const SUPPORTED: SupportedLocale[] = ['ko', 'en']

function detectInitialLocale(): SupportedLocale {
  const stored = (localStorage.getItem('locale') || '') as SupportedLocale
  if (SUPPORTED.includes(stored)) return stored
  const navLang = (navigator.language || '').toLowerCase().split('-')[0]
  if (SUPPORTED.includes(navLang as SupportedLocale)) return navLang as SupportedLocale
  return 'ko'
}

export const i18n = createI18n({
  legacy: false,
  locale: detectInitialLocale(),
  fallbackLocale: 'ko',
  messages: { ko, en },
  missingWarn: import.meta.env.DEV,
  fallbackWarn: false,
})

if (typeof document !== 'undefined') {
  document.documentElement.setAttribute('lang', i18n.global.locale.value)
}

export function setLocale(locale: SupportedLocale) {
  if (!SUPPORTED.includes(locale)) return
  i18n.global.locale.value = locale
  localStorage.setItem('locale', locale)
  document.documentElement.setAttribute('lang', locale)
}

export function getLocale(): SupportedLocale {
  return i18n.global.locale.value as SupportedLocale
}
