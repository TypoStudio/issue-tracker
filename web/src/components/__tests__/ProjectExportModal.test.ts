// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'
import ko from '@/i18n/locales/ko.json'

const m = vi.hoisted(() => ({ exportProjectAsItk: vi.fn(), alert: vi.fn() }))
vi.mock('@/utils/itkProject', () => ({ exportProjectAsItk: m.exportProjectAsItk }))
vi.mock('@/stores/dialogStore', () => ({ useDialog: () => ({ alert: m.alert }) }))
vi.mock('@/stores/orgStore', () => ({ useOrgStore: () => ({ activeSlug: 'acme' }) }))

import ProjectExportModal from '@/components/ProjectExportModal.vue'

const BaseModal = defineComponent({ template: '<div><slot :close="() => $emit(\'close\')" /><slot name="footer" :close="() => $emit(\'close\')" /></div>', emits: ['close'] })
const PiiReasonModal = defineComponent({ emits: ['confirm', 'close'], template: '<button data-test="reason" @click="$emit(\'confirm\', { reason: \'사유입니다\' })">r</button>' })

function open(template?: string) {
  const i18n = createI18n({ legacy: false, locale: 'ko', messages: { ko } as any })
  return mount(ProjectExportModal, { props: { project: { id: 'p', name: 'P', prefix: 'SRC', template } }, global: { plugins: [i18n], stubs: { BaseModal, PiiReasonModal } } })
}
const primary = (w: ReturnType<typeof open>) => w.findAll('button').find((b) => b.classes('btn-primary'))!

beforeEach(() => { m.exportProjectAsItk.mockReset(); m.alert.mockClear() })

describe('ProjectExportModal', () => {
  it('says what is not included', () => {
    expect(open().find('[data-test=not-included]').text()).toContain('웹훅')
  })

  it('offers contacts only for a CRM project, unchecked, and sends the choice', async () => {
    expect(open().find('[data-test=include-contacts]').exists()).toBe(false)
    m.exportProjectAsItk.mockResolvedValue([])
    const w = open('crm')
    const box = w.find('[data-test=include-contacts]')
    expect((box.element as HTMLInputElement).checked).toBe(false)
    await box.setValue(true)
    await primary(w).trigger('click')
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.exportProjectAsItk.mock.calls[0]![0].include).toMatchObject({ contacts: true })
  })

  it('asks for the reason first, then exports with it', async () => {
    m.exportProjectAsItk.mockResolvedValue([])
    const w = open()
    await w.findAll('input[type=checkbox]')[0]!.setValue(false)
    await primary(w).trigger('click')
    expect(m.exportProjectAsItk).not.toHaveBeenCalled()
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.exportProjectAsItk.mock.calls[0]![0]).toMatchObject({ projectId: 'p', prefix: 'SRC', orgSlug: 'acme', reason: '사유입니다', include: { attachments: false, comments: true } })
    expect(w.emitted('close')).toBeTruthy()
  })

  it('reports warnings and failures', async () => {
    m.exportProjectAsItk.mockResolvedValueOnce([{ kind: 'trimmed', name: 'SRC-1: title' }])
    let w = open()
    await primary(w).trigger('click')
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.alert.mock.calls[0]![0].message).toContain('SRC-1: title')
    m.exportProjectAsItk.mockRejectedValueOnce(new Error('거부'))
    w = open()
    await primary(w).trigger('click')
    await w.find('[data-test=reason]').trigger('click')
    await flushPromises()
    expect(m.alert.mock.calls[1]![0].message).toBe('거부')
    expect(w.emitted('close')).toBeFalsy()
  })
})
