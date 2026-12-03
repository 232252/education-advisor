// =============================================================
// batch 46 — WebUiSection 复制失败不得假成功
// copyUrl / 复制令牌用 void navigator.clipboard.writeText(...),
// 剪贴板写入被拒(权限/焦点)时 promise reject 无处理,
// 且成功 toast 已弹出 → 教师以为复制成功,粘贴的是旧内容。
// 契约: 写入失败给错误提示,不弹成功提示。
// =============================================================

import type { UnifiedSettings, WebUiStatus } from '@shared/types'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  writeText: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  getWebUiStatus: vi.fn(),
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
      getWebUiStatus: mocks.getWebUiStatus,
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
  mocks.getWebUiStatus.mockResolvedValue(status)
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
  const copyTokenButton = () => screen.getByRole('button', { name: '复制令牌' }) as HTMLButtonElement

  it('令牌还没加载时「复制令牌」不可点 —— 不让一次点击静默无反应;加载后可点(batch218)', async () => {
    // 状态是异步拉的。此前按钮一直可点:加载完成前点下去走的是 `if (!status?.accessToken) return`,
    // 既不复制也不提示。慢调度器下这个窗口被拉大,「复制失败」的用例就是这样等不到提示的。
    let release!: (value: WebUiStatus) => void
    mocks.getWebUiStatus.mockReturnValueOnce(new Promise<WebUiStatus>((resolve) => (release = resolve)))
    render(
      <MemoryRouter>
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText("本机 WebUI 与远程访问"))
    expect(copyTokenButton().disabled).toBe(true)
    fireEvent.click(copyTokenButton())
    expect(mocks.writeText).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    await act(async () => {
      release(status)
    })
    await waitFor(() => expect(copyTokenButton().disabled).toBe(false))
  })

  it('复制地址: 剪贴板写入失败给错误提示,不弹成功', async () => {
    mocks.writeText.mockRejectedValue(new Error('denied'))
    render(
      <MemoryRouter>
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    // Section 默认折叠,先点开标题
    fireEvent.click(screen.getByText("本机 WebUI 与远程访问"))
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
    fireEvent.click(screen.getByText("本机 WebUI 与远程访问"))
    // 等令牌加载完(按钮可点)再点:按钮出现 ≠ 令牌已到
    await waitFor(() => expect(copyTokenButton().disabled).toBe(false))
    fireEvent.click(copyTokenButton())
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalled())
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
  })
})