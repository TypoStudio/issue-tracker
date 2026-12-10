// Copy buttons on the code blocks of a rendered agent message (IST-105). The message is v-html, so
// the button is part of the HTML string and its click is caught by the dialog's own click handler.

import { actionIcon } from './uiIcons'

const COPIED_MS = 1500

function icon(key: string): string {
  return `<svg fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">${actionIcon(key)}</svg>`
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
}

/**
 * Wraps every `<pre>` in sanitized HTML with a copy button. Runs after the sanitizer, so the button
 * and its data attribute are ours and not the model's.
 */
export function addCodeCopyButtons(html: string, label: string): string {
  if (!html.includes('<pre')) return html
  const attr = escapeAttr(label)
  const button = `<button type="button" class="code-copy-btn" data-code-copy title="${attr}" aria-label="${attr}">${icon('copy')}</button>`
  return html
    .replace(/<pre(?=[\s>])/g, `<div class="code-copy-wrap">${button}<pre`)
    .replace(/<\/pre>/g, '</pre></div>')
}

/** The text a code block's button copies: the block as shown, without marked's trailing newline. */
export function codeBlockText(button: Element): string | null {
  const pre = button.parentElement?.querySelector('pre')
  return pre ? (pre.textContent ?? '').replace(/\n$/, '') : null
}

/**
 * Handles a click on a copy button. Answers whether the click was one, so the caller's other
 * click handling (issue-code links) can stop there.
 */
export function onCodeCopyClick(e: MouseEvent, copiedLabel: string): boolean {
  const button = (e.target as Element | null)?.closest?.('button[data-code-copy]')
  if (!button) return false
  e.preventDefault()
  const text = codeBlockText(button)
  if (text === null) return true
  void navigator.clipboard.writeText(text).then(() => {
    const label = button.getAttribute('title') ?? ''
    button.classList.add('copied')
    button.innerHTML = icon('check')
    button.setAttribute('title', copiedLabel)
    setTimeout(() => {
      button.classList.remove('copied')
      button.innerHTML = icon('copy')
      button.setAttribute('title', label)
    }, COPIED_MS)
  }).catch(() => {})
  return true
}
