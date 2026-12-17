import { getLocale, type SupportedLocale } from './index'

const LOCALE_TAGS: Record<SupportedLocale, string> = {
  ko: 'ko-KR',
  en: 'en-GB',
  ja: 'ja-JP',
}

const TIMEZONE_STORAGE_KEY = 'timezone'

export function getLocaleTag(locale = getLocale()): string {
  return LOCALE_TAGS[locale] || locale
}

export function setTimeZone(timezone: string | null | undefined) {
  if (!timezone) {
    localStorage.removeItem(TIMEZONE_STORAGE_KEY)
    return
  }
  localStorage.setItem(TIMEZONE_STORAGE_KEY, timezone)
}

export function getTimeZone(): string {
  return (
    localStorage.getItem(TIMEZONE_STORAGE_KEY)
    || Intl.DateTimeFormat().resolvedOptions().timeZone
    || 'Asia/Seoul'
  )
}

export function formatDate(
  value: string | number | Date,
  options: Intl.DateTimeFormatOptions,
) {
  const isDateOnly = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  const date = value instanceof Date
    ? value
    : isDateOnly
      ? new Date(`${value}T12:00:00`)
      : new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(getLocaleTag(), {
    ...options,
    timeZone: isDateOnly ? undefined : (options.timeZone ?? getTimeZone()),
  }).format(date)
}

export function compareText(a: string, b: string, options?: Intl.CollatorOptions) {
  return a.localeCompare(b, getLocaleTag(), options)
}
