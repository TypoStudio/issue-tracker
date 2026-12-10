// Collapsible settings sections. Settings pages are long enough that folding the parts you are not
// using is the difference between scanning and scrolling.
//
// Markup contract (styles live in main.scss):
//   - the card gets       :class="{ 'sec-collapsed': isSecCollapsed('<key>') }"
//   - its header row gets class="… sec-head"        (kept visible while collapsed)
//   - the title gets      class="… sec-toggle" @click="toggleSec('<key>')"
//
// The collapsed set is a per-device viewing preference, so it lives in localStorage rather than on
// the user record.

import { ref } from 'vue'

export function useCollapsibleSections(storageKey: string) {
  const read = (): string[] => {
    try {
      const raw = JSON.parse(localStorage.getItem(storageKey) || '[]')
      return Array.isArray(raw) ? raw : []
    } catch {
      return []
    }
  }

  const collapsed = ref<Set<string>>(new Set(read()))

  const isSecCollapsed = (key: string): boolean => collapsed.value.has(key)

  function toggleSec(key: string): void {
    const next = new Set(collapsed.value)
    next.has(key) ? next.delete(key) : next.add(key)
    collapsed.value = next
    localStorage.setItem(storageKey, JSON.stringify([...next]))
  }

  return { isSecCollapsed, toggleSec }
}
