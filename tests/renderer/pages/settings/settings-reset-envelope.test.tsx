// =============================================================
// batch 33 — 设置重置须查返回信封,失败不假成功
// executeReset 原不查 reset 返回 {success:false}(主进程失败)仍
// toast"重置完成"。契约: 失败信封 → 错误提示,不报成功。
// =============================================================

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import { clearWindowApi, setWindowApi } from '../../helpers/window-api'

const resetMock = vi.fn()
const toastMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
  warning: vi.fn(),
}))

vi.mock('../../../../src/renderer/stores/toastStore', () => ({ toast: toastMocks }))

beforeEach(() => {
  vi.clearAllMocks()
  resetMock.mockResolvedValue({ success: true })
  setWindowApi({
    settings: {
      get: vi.fn(async () => ({})),
      set: vi.fn(async () => ({ success: true })),
      reset: resetMock,
    },
    feishu: { onBotStatusUpdate: vi.fn(() => () => {}), botStatus: vi.fn(async () => null) },
    sys: {
      onUpdateProgress: vi.fn(() => () => {}),
      getVersion: vi.fn(async () => '0.0.0'),
      getRuntimeVersions: vi.fn(async () => ({})),
      checkUpdate: vi.fn(async () => ({ hasUpdate: false })),
    },
    eaa: {
      doctor: vi.fn(async () => ({ healthy: true, passed: 0, failed: 0, issues: [] })),
      validate: vi.fn(async () => ({ valid: true, total_events: 0, errors: [], warnings: [] })),
    },
    log: { list: vi.fn(async () => ({ success: true, data: [] })) },
    memory: { list: vi.fn(async () => ({ success: true, data: [] })) },
    backup: { listAuto: vi.fn(async () => ({ success: true, data: [] })) },
    channels: { list: vi.fn(async () => []), onStatusUpdate: vi.fn(() => () => {}) },
  })
})
afterEach(() => {
  clearWindowApi()
})

import { SettingsPage } from '../../../../src/renderer/pages/Settings/SettingsPage'

function renderPage() {
  return render(createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(SettingsPage)))
}

describe('SettingsPage — 重置失败信封', () => {
  it('reset 返回 {success:false} → 错误提示,不报重置完成', async () => {
    resetMock.mockResolvedValue({ success: false, error: '重置失败' })
    renderPage()
    // 等页面加载完成,点恢复默认按钮
    const resetBtn = await screen.findByRole('button', { name: /恢复默认|重置/ })
    await act(async () => {
      fireEvent.click(resetBtn)
    })
    // 确认弹窗 → 点确认
    const confirmBtn = await screen.findByRole('button', { name: /确认|确定/ })
    await act(async () => {
      fireEvent.click(confirmBtn)
    })
    await waitFor(() => expect(resetMock).toHaveBeenCalled())
    await waitFor(() => expect(toastMocks.error).toHaveBeenCalled())
    expect(toastMocks.success).not.toHaveBeenCalled()
  })
})