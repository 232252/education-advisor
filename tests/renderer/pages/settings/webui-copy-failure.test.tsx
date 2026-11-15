// =============================================================
// batch 46 — WebUiSection 复制失败不得假成功
// copyUrl / 复制令牌用 void navigator.clipboard.writeText(...),
// 剪贴板写入被拒(权限/焦点)时 promise reject 无处理,
// 且成功 toast 已弹出 → 教师以为复制成功,粘贴的是旧内容。
// 契约: 写入失败给错误提示,不弹成功提示。
// =============================================================

import type { UnifiedSettings, WebUiStatus } from '@shared/types'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  writeText: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}))

const status: WebUiStatus = {
  mode: 'always',
  listening: true,
  protocol: 'https',
  bind: 'lan',
  listenHost: '0.0.0.0',
  ipv6: false,
  port: 18765,
  urls: ['https://127.0.0.1:18765/?k=token'],
  lanIpv4: ['https://192.168.1.8:18765/?k=token'],
  lanIpv6: [],
  inSchedule: true,
  fingerprintSha256: null,
  usingCustomCert: false,
  tokenBits: 256,
  accessToken: 'token-abcdefgh12345678',
  error: null,
}

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    sys: {
      getWebUiStatus: async () => status,
      openWebUi: async () => ({ success: true }),
      regenerateWebUiToken: async () => ({ success: true }),
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: mocks.toastSuccess, error: mocks.toastError, warning: vi.fn(), info: vi.fn() },
}))

import { WebUiSection } from '../../../../src/renderer/pages/Settings/sections/WebUiSection'

const settings = {
  general: {
    webUiMode: 'always',
    webUiPort: 18765,
    webUiProtocol: 'https',
    webUiBind: 'lan',
    webUiIpv6: true,
    webUiScheduleDays: [1, 2, 3, 4, 5],
    webUiScheduleStart: '08:00',
    webUiScheduleEnd: '22:00',
    webUiTlsCertPath: '',
    webUiTlsKeyPath: '',
  },
} as unknown as UnifiedSettings

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = () => {}
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: mocks.writeText },
  })
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('WebUiSection — 复制失败提示', () => {
  it('复制地址: 剪贴板写入失败给错误提示,不弹成功', async () => {
    mocks.writeText.mockRejectedValue(new Error('denied'))
    render(
      <MemoryRouter>
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    // Section 默认折叠,先点开标题
    fireEvent.click(screen.getByText('本机 WebUI'))
    fireEvent.click(await screen.findByText('复制地址'))
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })

  it('复制令牌: 剪贴板写入失败给错误提示,不弹成功', async () => {
    mocks.writeText.mockRejectedValue(new Error('denied'))
    render(
      <MemoryRouter>
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText('本机 WebUI'))
    fireEvent.click(await screen.findByText('复制令牌'))
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })
})