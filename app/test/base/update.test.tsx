import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { App } from '../../src/base/App'
import { createFakeApi, type FakeState } from '../../src/base/platform/fake'
import type { UpdateStatusView } from '../../src/base/platform/api'

function show(state: FakeState = 'update', lang: 'ko' | 'en' = 'en') {
  const f = createFakeApi({ lang, state, stepMs: 0 })
  render(<App api={f.api} lang={lang} screen="update" />)
  return f
}

describe('update offer window', () => {
  it('offers the new version with its date and the reader’s changes, without the address', async () => {
    const { container } = render(<App api={createFakeApi({ lang: 'ko', state: 'update' }).api} lang="ko" screen="update" />)
    await screen.findByRole('heading', { name: '새 버전이 나왔습니다' })
    expect(screen.getByLabelText('지금 버전').textContent).toBe('0.3.17')
    expect(screen.getByLabelText('새 버전').textContent).toBe('0.3.18')
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    const text = container.textContent ?? ''
    expect(text).toContain(__BRAND__.productName)
    expect(text).toContain('2026')
    expect(text).toContain('에이전트 세션은 모두 끝납니다')
    for (const gone of ['###', '**', 'https://', 'github.com', '받는 곳', 'Install so features']) expect(text).not.toContain(gone)
    expect(screen.getByRole('button', { name: '나중에' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '지금 설치' })).toBeTruthy()
  })
  it('installs once on 지금 설치 and then says it is installing', async () => {
    const f = show()
    const install = await screen.findByRole('button', { name: 'Install now' })
    fireEvent.click(install)
    fireEvent.click(install)
    await screen.findByRole('heading', { name: 'Installing the update' })
    expect(f.calls.filter((c) => c.name === 'updateOfferInstall')).toHaveLength(1)
    // The version and the changes being installed stay on screen.
    expect(screen.getByLabelText('New version').textContent).toBe('0.3.18')
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Install now' }).getAttribute('aria-disabled')).toBe('true')
  })
  it('shows a refused install inline and keeps the window', async () => {
    const f = createFakeApi({ lang: 'en', state: 'update' })
    const updateOfferInstall = vi.fn(async () => {
      throw new Error('설치할 업데이트가 없습니다')
    })
    render(<App api={{ ...f.api, updateOfferInstall }} lang="en" screen="update" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Install now' }))
    await screen.findByText('설치할 업데이트가 없습니다')
    expect(f.calls.some((c) => c.name === 'closeUpdateOffer')).toBe(false)
  })
  it('shows a failed install with its error and only a way out', async () => {
    const f = createFakeApi({ lang: 'en', state: 'update' })
    let status: UpdateStatusView = await f.api.updateOfferStatus()
    const updateOfferStatus = vi.fn(async () => structuredClone(status))
    const { rerender } = render(<App api={{ ...f.api, updateOfferStatus }} lang="en" screen="update" />)
    await screen.findByRole('heading', { name: 'A new version is available' })
    status = { ...status, app: { state: 'failed', error: 'The download was cut off.' } }
    rerender(<App api={{ ...f.api, updateOfferStatus: vi.fn(async () => structuredClone(status)) }} lang="en" screen="update" />)
    await screen.findByText('The download was cut off.')
    expect(screen.queryByRole('button', { name: 'Install now' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy()
  })
  it('says there is nothing to install when the update is gone', async () => {
    const f = show('ready')
    await screen.findByRole('heading', { name: 'No update to install' })
    expect(screen.queryByRole('button', { name: 'Install now' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(f.calls.some((c) => c.name === 'closeUpdateOffer')).toBe(true))
  })
  it('closes on 나중에 and on Escape, never installing', async () => {
    const f = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Later' }))
    await waitFor(() => expect(f.calls.filter((c) => c.name === 'closeUpdateOffer')).toHaveLength(1))
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    await waitFor(() => expect(f.calls.filter((c) => c.name === 'closeUpdateOffer')).toHaveLength(2))
    expect(f.calls.some((c) => c.name === 'updateOfferInstall' || c.name === 'installAppUpdate')).toBe(false)
  })
})
