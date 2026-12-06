// =============================================================
// RemoteAccessCenter — 侧栏底部的「远程控制」手机入口
// 覆盖: 能力位门禁(手机 / 局域网浏览器不渲染)、状态点、
//       一步开启并生成二维码、二维码是可直接打开的 /pair 链接、
//       断开 / 停止、深链到设置的远程分区、Esc 关闭
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteAccessStatus } from '@shared/remote-protocol'

const api = vi.hoisted(() => ({
  status: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  pair: vi.fn(),
  revoke: vi.fn(),
}))
const navigate = vi.fn()

// 仅 mock useNavigate,MemoryRouter 等其余能力用真实实现
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => navigate }
})
vi.mock('../../../src/renderer/lib/ipc-client', () => ({ getAPI: () => ({ remoteAccess: api }) }))
vi.mock('../../../src/renderer/stores/toastStore', () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))
vi.mock('../../../src/renderer/components/connection-center/QrCode', () => ({
  QrCode: ({ value }: { value: string }) => <div role="img" aria-label="QR code" data-qr-value={value} />,
}))

import { MemoryRouter } from 'react-router-dom'
import { RemoteAccessCenter } from '../../../src/renderer/components/connection-center/RemoteAccessCenter'
import { computePopoverStyle } from '../../../src/renderer/components/connection-center/RemoteAccessPanel'
import { setWebUiCapabilities } from '../../../src/renderer/lib/runtime-env'

/** 桌面主窗口 hello 里宣告的能力(remote:* 是 native-device)。 */
const HOST_CAPABILITIES = ['public-read', 'business-write', 'host-admin', 'native-device']

const pairing = {
  v: 1,
  relay: 'https://ea.qdzwwqd.top',
  deviceId: 'device-1',
  pub: 'pub',
  eph: 'eph',
  sig: 'sig',
  code: 'secret',
  exp: 1999999999,
}

function status(partial: Partial<RemoteAccessStatus> = {}): RemoteAccessStatus {
  return {
    enabled: true,
    state: 'online',
    relayUrl: 'https://ea.qdzwwqd.top',
    deviceId: 'device-1',
    pairing: null,
    pairingExpiresAt: null,
    controllerEpoch: null,
    connectionMode: 'p2p',
    error: null,
    relayAuth: 'off',
    account: null,
    authIssue: null,
    ...partial,
  }
}

function renderCenter(): void {
  render(
    <MemoryRouter>
      <RemoteAccessCenter />
    </MemoryRouter>,
  )
}

describe('RemoteAccessCenter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    act(() => setWebUiCapabilities(HOST_CAPABILITIES))
  })
  afterEach(() => {
    cleanup()
    act(() => setWebUiCapabilities([]))
  })

  it('没有 native-device 能力(手机 / 局域网浏览器)时不渲染入口,也不轮询', async () => {
    act(() => setWebUiCapabilities(['public-read', 'business-write', 'host-admin']))
    api.status.mockResolvedValue(status({}))
    renderCenter()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(screen.queryByTestId('remote-access-entry')).toBeNull()
    expect(api.status).not.toHaveBeenCalled()
  })

  it('入口是手机图标按钮,状态点跟着远程状态走', async () => {
    api.status.mockResolvedValue(
      status({ state: 'pairing', pairing, pairingExpiresAt: Date.now() + 60_000 }),
    )
    renderCenter()
    expect(screen.getByRole('button', { name: '远程控制' })).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByTestId('remote-access-badge').getAttribute('data-state')).toBe('pairing'),
    )
  })

  it('已关闭时:面板主按钮一步完成「开启」与「生成二维码」', async () => {
    let started = false
    api.status.mockImplementation(async () =>
      status(started ? { state: 'online' } : { enabled: false, state: 'disabled', connectionMode: 'offline' }),
    )
    api.start.mockImplementation(async () => {
      started = true
      return status({ state: 'online' })
    })
    api.pair.mockResolvedValue(
      status({ state: 'pairing', pairing, pairingExpiresAt: Date.now() + 90_000 }),
    )
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    fireEvent.click(await screen.findByRole('button', { name: '开启并生成二维码' }))
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(api.pair).toHaveBeenCalledTimes(1))
    const qr = await screen.findByRole('img', { name: 'QR code' })
    // 手机相机扫码要能直接打开配对页:内容是链接,配对载荷放在 fragment 里。
    expect(qr.getAttribute('data-qr-value')).toMatch(/^https:\/\/ea\.qdzwwqd\.top\/pair#/)
    expect(qr.getAttribute('data-qr-value')).not.toContain('secret')
  })

  it('被控制时显示连接方式;断开与停止调用对应 API', async () => {
    api.status.mockResolvedValue(status({ state: 'controlled', controllerEpoch: 3, connectionMode: 'turn' }))
    api.revoke.mockResolvedValue(status({ state: 'online', controllerEpoch: null }))
    api.stop.mockResolvedValue(status({ enabled: false, state: 'disabled', connectionMode: 'offline' }))
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    expect(await screen.findByText('正在被控制')).toBeTruthy()
    expect(screen.getAllByText(/TURN 加密中继/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: '一键断开当前控制者' }))
    await waitFor(() => expect(api.revoke).toHaveBeenCalledTimes(1))
    // 动作在途时按钮是禁用的;等界面提交完(按钮解禁)再点,慢调度器下才不靠运气。
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '停止远程访问' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    )
    fireEvent.click(screen.getByRole('button', { name: '停止远程访问' }))
    await waitFor(() => expect(api.stop).toHaveBeenCalledTimes(1))
  })

  it('「远程访问设置」深链到设置里的远程分区并收起面板', async () => {
    api.status.mockResolvedValue(status({}))
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    fireEvent.click(await screen.findByRole('button', { name: '远程访问设置' }))
    expect(navigate).toHaveBeenCalledWith('/settings#remote')
    await waitFor(() => expect(screen.queryByTestId('remote-access-panel')).toBeNull())
  })

  it('点入口外或按 Esc 收起面板;再点重新展开', async () => {
    api.status.mockResolvedValue(status({}))
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    const panel = await screen.findByTestId('remote-access-panel')
    // 弹层内部的按下不算「点外面」。
    fireEvent.mouseDown(panel)
    expect(screen.getByTestId('remote-access-panel')).not.toBeNull()
    fireEvent.mouseDown(document.body)
    await waitFor(() => expect(screen.queryByTestId('remote-access-panel')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    await screen.findByTestId('remote-access-panel')
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('remote-access-panel')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    await screen.findByTestId('remote-access-panel')
  })

  it('开启失败(主进程回 error 状态)时不接着要配对码,并把原因显示出来', async () => {
    api.status.mockResolvedValue(status({ enabled: false, state: 'disabled', connectionMode: 'offline' }))
    api.start.mockResolvedValue(status({ state: 'error', error: 'Agent exited (code=1)' }))
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    fireEvent.click(await screen.findByRole('button', { name: '开启并生成二维码' }))
    await waitFor(() => expect(api.start).toHaveBeenCalledTimes(1))
    expect(await screen.findByTestId('remote-access-panel-error')).not.toBeNull()
    expect(api.pair).not.toHaveBeenCalled()
    expect(screen.queryByRole('img', { name: 'QR code' })).toBeNull()
  })

  it('status() 抛错时保留上一次的状态并显示错误,不把入口打成红色', async () => {
    api.status
      .mockResolvedValueOnce(status({ state: 'online' }))
      .mockRejectedValue(new Error('bridge closed'))
    renderCenter()
    await waitFor(() =>
      expect(screen.getByTestId('remote-access-badge').getAttribute('data-state')).toBe('online'),
    )
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    expect(await screen.findByTestId('remote-access-panel-error')).not.toBeNull()
    expect(screen.getByTestId('remote-access-badge').getAttribute('data-state')).toBe('online')
  })

  it('中继要求登录而没登录:显示本地化提示,一键跳到设置里的远程分区去登录', async () => {
    api.status.mockResolvedValue(
      status({
        state: 'error',
        connectionMode: 'offline',
        relayAuth: 'required',
        authIssue: 'login-required',
        error: '中继已开启账号登录：请先在「设置 → 远程访问 → 中继账号」里登录。',
      }),
    )
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    expect((await screen.findByTestId('remote-access-panel-error')).textContent).toContain(
      '这个中继需要登录',
    )
    fireEvent.click(await screen.findByRole('button', { name: '去设置里登录中继账号' }))
    expect(navigate).toHaveBeenCalledWith('/settings#remote')
  })

  it('与中继断开、正在重连:显示中文提示,不把 Go 的原始英文报错摆到界面上', async () => {
    api.status.mockResolvedValue(
      status({
        state: 'online',
        connectionMode: 'offline',
        error: 'failed to ping: use of closed network connection',
      }),
    )
    renderCenter()
    fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
    const problem = await screen.findByTestId('remote-access-panel-error')
    expect(problem.textContent).toContain('正在自动重连')
    expect(problem.textContent).not.toContain('failed to ping')
  })
})

describe('computePopoverStyle', () => {
  const viewport = { width: 1280, height: 800 }
  const rect = (left: number, top: number, width = 32, height = 32) =>
    new DOMRect(left, top, width, height)

  it('下方放得下:贴着按钮下方,右缘对齐', () => {
    const style = computePopoverStyle(rect(900, 100), viewport)
    expect(style.top).toBe(100 + 32 + 8)
    expect(style.bottom).toBeUndefined()
    expect(style.left).toBe(900 + 32 - 328)
  })

  it('侧栏底部入口:下方放不下且上方更宽裕 → 往上开', () => {
    const style = computePopoverStyle(rect(16, 740), viewport)
    expect(style.bottom).toBe(800 - 740 + 8)
    expect(style.top).toBeUndefined()
    expect(style.left).toBe(8)
  })

  it('窄窗口里右缘不出屏', () => {
    // 入口贴着窗口右缘:弹层整体左移,右缘留在窗口内。
    const style = computePopoverStyle(rect(350, 100), { width: 360, height: 800 })
    expect(style.left).toBe(360 - 328 - 8)
    expect((style.left ?? 0) + 328).toBeLessThanOrEqual(360 - 8)
    // 入口靠左(折叠后的侧栏):至少留出边距,不贴到窗口外。
    const narrow = computePopoverStyle(rect(4, 740), { width: 360, height: 800 })
    expect(narrow.left).toBe(8)
  })
})
