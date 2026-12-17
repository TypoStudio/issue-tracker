import { describe, expect, test } from 'vitest'
import { screen } from '@testing-library/react'
import { useTranslator } from '@astryxdesign/core/i18n'
import enCatalog from '@astryxdesign/core/locales/en.json'
import koCatalog from '@astryxdesign/core/locales/ko-KR.json'
import jaCatalog from '@astryxdesign/core/locales/ja-JP.json'
import { renderUi } from '../../test/render'
import { astryxKoOverrides } from './astryxKo'
import { astryxJaOverrides } from './astryxJa'
import { format, useT } from './I18n'
import { en, ko } from './messages'
import { ja } from './messagesJa'

describe('dictionaries', () => {
  test('ko and en have the same keys, none empty, and the same placeholders', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ko).sort())
    for (const k of Object.keys(ko) as Array<keyof typeof ko>) {
      expect(ko[k].trim(), k).not.toBe('')
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
      expect(ph(en[k]), k).toEqual(ph(ko[k]))
    }
  })
  test('ja has the same keys as ko, in en\'s order, none empty, and the same placeholders', () => {
    expect(Object.keys(ja)).toEqual(Object.keys(en))
    expect(Object.keys(ja).sort()).toEqual(Object.keys(ko).sort())
    const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort()
    for (const k of Object.keys(ko) as Array<keyof typeof ko>) {
      expect(ja[k].trim(), k).not.toBe('')
      expect(ph(ja[k]), k).toEqual(ph(ko[k]))
    }
  })
  test('format fills placeholders and leaves unknown ones', () => {
    expect(format('{a} / {b}', { a: 1 })).toBe('1 / {b}')
  })
})

describe('Astryx Korean fill-ins', () => {
  test('every override is a real Astryx key the shipped ko-KR catalogue lacks', () => {
    for (const k of Object.keys(astryxKoOverrides)) {
      expect(enCatalog, k).toHaveProperty([k])
      expect(koCatalog, k).not.toHaveProperty([k])
    }
  })
  test('the provider serves them: a missing key reads Korean, not English', () => {
    function Probe() {
      const t = useTranslator()
      const ours = useT()
      return (
        <span>
          {t('@astryx.codeBlock.copyFailed')}|{t('@astryx.chat.status.sent')}|{ours('chat.resume')}
        </span>
      )
    }
    renderUi(<Probe />)
    expect(screen.getByText('클립보드에 복사하지 못했습니다.|보냄|이어서 시작')).toBeTruthy()
  })
  test('English uses the English catalogue and dictionary', () => {
    function Probe() {
      const t = useTranslator()
      const ours = useT()
      return <span>{`${t('@astryx.codeBlock.copyFailed')}|${ours('chat.resume')}`}</span>
    }
    renderUi(<Probe />, { lang: 'en' })
    expect(screen.getByText('Failed to copy value to clipboard.|Resume')).toBeTruthy()
  })
})

describe('Astryx Japanese fill-ins', () => {
  test('every override is a real Astryx key the shipped ja-JP catalogue lacks', () => {
    for (const k of Object.keys(astryxJaOverrides)) {
      expect(enCatalog, k).toHaveProperty([k])
      expect(jaCatalog, k).not.toHaveProperty([k])
    }
  })
  test('it fills the same keys as the Korean fill-ins', () => {
    expect(Object.keys(astryxJaOverrides).sort()).toEqual(Object.keys(astryxKoOverrides).sort())
  })
  test('Japanese reads Japanese: a filled-in Astryx key, a shipped one, and ours', () => {
    function Probe() {
      const t = useTranslator()
      const ours = useT()
      return <span>{`${t('@astryx.codeBlock.copyFailed')}|${t('@astryx.chat.status.sent')}|${ours('chat.resume')}`}</span>
    }
    renderUi(<Probe />, { lang: 'ja' })
    expect(screen.getByText('クリップボードにコピーできませんでした。|送信済み|続きから再開')).toBeTruthy()
  })
  test('the ICU plural fill-in formats', () => {
    function Probe() {
      const t = useTranslator()
      return <span>{`${t('@astryx.chat.pastedText.label', { lines: 3, chars: 120 })}|${t('@astryx.table.selection.selectedCount', { count: 2 })}`}</span>
    }
    renderUi(<Probe />, { lang: 'ja' })
    expect(screen.getByText('3行、120文字|2 件選択中')).toBeTruthy()
  })
})
