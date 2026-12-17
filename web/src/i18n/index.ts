// Phase 9-1: vue-i18n initialization
// Priority: localStorage['locale'] → user.locale (setLocale called from authStore) → navigator.language → 'ko'

import { createI18n } from 'vue-i18n'
import ko from './locales/ko.json'
import en from './locales/en.json'
import ja from './locales/ja.json'

export type SupportedLocale = 'ko' | 'en' | 'ja'

const SUPPORTED: SupportedLocale[] = ['ko', 'en', 'ja']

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
  // Japanese falls back to English, the others to Korean (the source catalogue).
  fallbackLocale: { ja: ['en', 'ko'], default: ['ko'] },
  messages: { ko, en, ja },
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
