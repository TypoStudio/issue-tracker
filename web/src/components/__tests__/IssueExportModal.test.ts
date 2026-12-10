// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'
import ko from '@/i18n/locales/ko.json'

const m = vi.hoisted(() => ({ exportIssueAsItk: vi.fn(), fetchIssueExport: vi.fn(), buildIssuePrintHtml: vi.fn(() => '<p/>'), printIssue: vi.fn(), alert: vi.fn() }))
vi.mock('@/utils/itkTransfer', () => ({ exportIssueAsItk: m.exportIssueAsItk, fetchIssueExport: m.fetchIssueExport }))
vi.mock('@/utils/issuePrint', () => ({ buildIssuePrintHtml: m.buildIssuePrintHtml, printIssue: m.printIssue }))
vi.mock('@/stores/dialogStore', () => ({ useDialog: () => ({ alert: m.alert }) }))
vi.mock('@/stores/orgStore', () => ({ useOrgStore: () => ({ activeSlug: 'acme' }) }))

import IssueExportModal from '@/components/IssueExportModal.vue'

const BaseModal = defineComponent({ template: '<div><slot :close="() => $emit(\'close\')" /><slot name="footer" :close="() => $emit(\'close\')" /></div>', emits: ['close'] })
const PiiReasonModal = defineComponent({ props: ['busy'], emits: ['confirm', 'close'], template: '<button data-test="reason" @click="$emit(\'confirm\', { reason: \'사유입니다\', reveal: false })">reason</button>' })

function open() {
  const i18n = createI18n({ legacy: false, locale: 'ko', messages: { ko } as any })
  return mount(IssueExportModal, {
    props: { issue: { id: 'i', projectId: 'p', code: 'S-1', title: 'T' } },
    global: { plugins: [i18n], stubs: { BaseModal, PiiReasonModal } },
  })
}
const primary = (w: ReturnType<typeof open>) => w.findAll('button').find((b) => b.classes('btn-primary'))!

beforeEach(() => { Object.values(m).forEach((f) => (f as any).mockClear()); m.exportIssueAsItk.mockReset(); m.fetchIssueExport.mockReset() })

describe('IssueExportModal', () => {
  it('asks for the reason before anything is requested', async () => {
    const w = open()
    expect(w.find('[data-test=reason]').exists()).toBe(false)
    await primary(w).trigger('click')
    expect(w.find('[data-test=reason]').exists()).toBe(true)
    expect(m.exportIssueAsItk).not.toHaveBeenCalled()
  })

  it('exports with the chosen options and reason, then closes', async () => {
    m.exportIssueAsItk.mockResolvedValue([])
    const w = open()
    await w.findAll('input[type=checkbox]')[2]!.setValue(false)
    await primary(w).trigger('click')
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.exportIssueAsItk.mock.calls[0]![0]).toMatchObject({ reason: '사유입니다', orgSlug: 'acme', include: { attachments: true, subIssues: true, comments: false } })
    expect(w.emitted('close')).toBeTruthy()
  })

  it('tells the person what was left out', async () => {
    m.exportIssueAsItk.mockResolvedValue([{ kind: 'inline_image_skipped', name: 'dead.png' }])
    const w = open()
    await primary(w).trigger('click')
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.alert.mock.calls[0]![0].message).toContain('dead.png')
  })

  it('reports a refused export and stays open', async () => {
    m.exportIssueAsItk.mockRejectedValue(new Error('감사로그 실패'))
    const w = open()
    await primary(w).trigger('click')
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.alert.mock.calls[0]![0].message).toBe('감사로그 실패')
    expect(w.emitted('close')).toBeFalsy()
  })

  it('makes a PDF without attachments, sending the pdf format', async () => {
    m.fetchIssueExport.mockResolvedValue({ issues: [], people: [], manifest: {} })
    const w = open()
    await w.find('input[value=pdf]').setValue(true)
    expect(w.text()).not.toContain('첨부파일')
    await primary(w).trigger('click')
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.fetchIssueExport.mock.calls[0]!.slice(2)).toEqual([{ attachments: false, subIssues: true, comments: true }, { reason: '사유입니다', format: 'pdf' }])
    expect(m.printIssue).toHaveBeenCalledTimes(1)
    expect(m.exportIssueAsItk).not.toHaveBeenCalled()
  })
})
