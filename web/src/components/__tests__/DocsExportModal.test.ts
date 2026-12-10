// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'
import ko from '@/i18n/locales/ko.json'

const m = vi.hoisted(() => ({ run: vi.fn(), alert: vi.fn() }))
vi.mock('@/utils/itkDocs', () => ({ exportDocsAsItk: m.run }))
vi.mock('@/stores/dialogStore', () => ({ useDialog: () => ({ alert: m.alert }) }))
vi.mock('@/stores/orgStore', () => ({ useOrgStore: () => ({ activeSlug: 'acme' }) }))

import DocsExportModal from '@/components/DocsExportModal.vue'

const BaseModal = defineComponent({ template: '<div><slot /><slot name="footer" :close="() => $emit(\'close\')" /></div>', emits: ['close'] })
const Reason = defineComponent({ template: '<button data-test="confirm" @click="$emit(\'confirm\', { reason: \'이관\' })" />', emits: ['confirm', 'close'] })
const open = (props: Record<string, unknown> = {}) => mount(DocsExportModal, { props: { spaceId: 'org', spaceName: '조직', ...props }, global: { plugins: [createI18n({ legacy: false, locale: 'ko', messages: { ko } as any })], stubs: { BaseModal, PiiReasonModal: Reason } } })

beforeEach(() => { m.run.mockReset().mockResolvedValue([]); m.alert.mockClear() })

describe('DocsExportModal', () => {
  it('asks for a reason, then exports what was ticked', async () => {
    const w = open()
    await w.find('[data-test=include-versions]').setValue(false)
    await w.find('[data-test=export]').trigger('click')
    await w.find('[data-test=confirm]').trigger('click')
    await flushPromises()
    expect(m.run.mock.calls[0]![0]).toMatchObject({ spaceId: 'org', reason: '이관', include: { attachments: true, comments: true, versions: false, reactions: false }, orgSlug: 'acme' })
    expect(w.emitted('close')).toBeTruthy()
  })

  it('exports one page and what is under it from a document', async () => {
    const w = open({ root: { id: 'd1', title: '문서' } })
    await w.find('[data-test=export]').trigger('click')
    await w.find('[data-test=confirm]').trigger('click')
    await flushPromises()
    expect(m.run.mock.calls[0]![0].rootDocId).toBe('d1')
  })

  it('stays open and says why when it fails', async () => {
    m.run.mockRejectedValue(new Error('거부'))
    const w = open()
    await w.find('[data-test=export]').trigger('click')
    await w.find('[data-test=confirm]').trigger('click')
    await flushPromises()
    expect(m.alert.mock.calls[0]![0].message).toBe('거부')
    expect(w.emitted('close')).toBeFalsy()
  })
})
