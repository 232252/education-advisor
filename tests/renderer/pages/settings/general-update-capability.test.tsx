import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import defaults from '../../../../config/default-settings.json'

const mocks = vi.hoisted(() => ({ checkUpdate: vi.fn() }))
vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  errText: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  getAPI: () => ({
    sys: { checkUpdate: mocks.checkUpdate, onUpdateProgress: () => () => {} },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('../../../../src/renderer/i18n', () => ({
  useT: () => ({ t: (_k: string, def?: string) => def ?? _k }),
  setLang: vi.fn(),
}))

import { GeneralSection } from '../../../../src/renderer/pages/Settings/sections/GeneralSection'
import { setWebUiCapabilities, setWebUiRuntime } from '../../../../src/renderer/lib/runtime-env'
import { toast } from '../../../../src/renderer/stores/toastStore'

function renderSection() {
  render(
    <MemoryRouter>
      <GeneralSection settings={defaults as never} onSave={vi.fn()} />
    </MemoryRouter>,
  )
  fireEvent.click(screen.getByText('settings.section.general'))
}

beforeEach(() => {
  vi.clearAllMocks()
  setWebUiRuntime(true)
  setWebUiCapabilities(['public-read', 'business-write'])
})
afterEach(() => {
  setWebUiRuntime(false)
  setWebUiCapabilities([])
})

describe('GeneralSection 更新检查能力', () => {
  it('教师禁用更新检查并说明需要 host-admin', () => {
    renderSection()
    const button = screen.getByRole('button', { name: '检查更新' }) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(screen.getByText(/检查更新需 host-admin 权限/)).toBeTruthy()
    expect(mocks.checkUpdate).not.toHaveBeenCalled()
  })

  it('能力拒绝时显示结构化 ACL 原因而非成功', async () => {
    setWebUiCapabilities(['host-admin'])
    mocks.checkUpdate.mockRejectedValue(
      Object.assign(new Error('check denied'), {
        code: 'CAPABILITY_DENIED',
        capability: 'host-admin',
        recoverAction: 'login-with-required-role',
      }),
    )
    renderSection()
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalled())
    const message = vi.mocked(toast.error).mock.calls[0]?.[0] as string
    expect(message).toContain('CAPABILITY_DENIED')
    expect(message).toContain('host-admin')
    expect(message).toContain('check denied')
    expect(toast.success).not.toHaveBeenCalled()
  })
})
