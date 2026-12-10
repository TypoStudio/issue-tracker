import type { Directive } from 'vue'

let tipEl: HTMLDivElement | null = null
let tipArrow: HTMLDivElement | null = null
let installed = false

const ensureTipEl = () => {
  if (tipEl) return
  tipEl = document.createElement('div')
  tipEl.className = 'v-tip-popup'
  Object.assign(tipEl.style, {
    position: 'fixed', zIndex: '99999', padding: '4px 10px',
    background: '#1a1d24', color: '#fff', fontSize: '11px',
    fontWeight: '500', borderRadius: '6px', whiteSpace: 'nowrap',
    pointerEvents: 'none', boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
    opacity: '0', transition: 'opacity 0.08s', top: '-9999px', left: '-9999px',
  } as CSSStyleDeclaration)
  document.body.appendChild(tipEl)
  tipArrow = document.createElement('div')
  Object.assign(tipArrow.style, {
    position: 'fixed', zIndex: '99999', width: '0', height: '0',
    borderTop: '6px solid transparent', borderBottom: '6px solid transparent',
    borderRight: '6px solid #1a1d24',
    pointerEvents: 'none', opacity: '0', transition: 'opacity 0.08s',
    top: '-9999px', left: '-9999px',
  } as CSSStyleDeclaration)
  document.body.appendChild(tipArrow)
}

const showTip = (target: HTMLElement, text: string) => {
  ensureTipEl()
  if (!tipEl || !tipArrow) return
  tipEl.textContent = text
  const rect = target.getBoundingClientRect()
  tipEl.style.left = (rect.right + 10) + 'px'
  tipEl.style.top = (rect.top + rect.height / 2) + 'px'
  tipEl.style.transform = 'translateY(-50%)'
  tipEl.style.opacity = '1'
  tipArrow.style.left = (rect.right + 4) + 'px'
  tipArrow.style.top = (rect.top + rect.height / 2) + 'px'
  tipArrow.style.transform = 'translateY(-50%)'
  tipArrow.style.opacity = '1'
}
const hideTip = () => {
  if (!tipEl || !tipArrow) return
  tipEl.style.opacity = '0'
  tipArrow.style.opacity = '0'
  tipEl.style.top = tipArrow.style.top = '-9999px'
}

const findTipTarget = (e: Event): { el: HTMLElement; text: string } | null => {
  let node = e.target as HTMLElement | null
  while (node && node !== document.body) {
    const text = node.dataset?.tip
    if (text) return { el: node, text }
    node = node.parentElement
  }
  return null
}

const install = () => {
  if (installed) return
  installed = true
  document.addEventListener('mouseover', (e) => {
    const found = findTipTarget(e)
    if (found) showTip(found.el, found.text)
    else hideTip()
  }, true)
  document.addEventListener('mouseout', (e) => {
    const found = findTipTarget(e)
    if (!found) hideTip()
  }, true)
  document.addEventListener('click', () => hideTip(), true)
  window.addEventListener('scroll', () => hideTip(), true)
}

export const vTip: Directive<HTMLElement, string | false | undefined> = {
  mounted(el, binding) {
    install()
    const v = binding.value
    if (v) el.dataset.tip = String(v); else delete el.dataset.tip
  },
  updated(el, binding) {
    const v = binding.value
    if (v) el.dataset.tip = String(v); else delete el.dataset.tip
  },
  beforeUnmount(el) {
    delete el.dataset.tip
    hideTip()
  },
}
