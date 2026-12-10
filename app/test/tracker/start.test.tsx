// The app's own feature window: nothing opens it (the app launches into its server windows), so it is
// the smallest page the base takes — mounted through the base, it says it started and calls nothing
// else, and the feature has no commands of its own.
import { afterEach, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { serverChoices, resolve as modules } from '../../../scripts/modules.mjs'

const ipc = vi.hoisted(() => vi.fn(async (_command: string, _args?: unknown): Promise<unknown> => undefined))
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: ipc }))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ listen: async () => () => {} }),
}))

const root = resolve(import.meta.dirname, '../../..')

afterEach(() => {
  ipc.mockClear()
  document.body.innerHTML = ''
})

it('launches into the server windows, and the picker offers no conversations', () => {
  expect(serverChoices(modules({}), resolve(root, 'brand.json'))).toEqual({ launch: 'servers', pickerAgent: false })
})

it('shows the product’s name and calls nothing but that it started', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  await import('../../src/tracker/main')
  await waitFor(() => expect(ipc).toHaveBeenCalledWith('ui_booted'))
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(__BRAND__.productName)
  expect(screen.queryByRole('button')).toBeNull()
  expect([...new Set(ipc.mock.calls.map(([command]) => command))]).toEqual(['ui_booted'])
  const names = readFileSync(resolve(root, 'app/src-tauri/src/tracker/command_names.rs'), 'utf8')
  expect(names).toContain('pub const COMMANDS: &[&str] = &[];')
})
