// =============================================================
// RemoteAccessCenter — 侧栏底部的「远程控制」手机入口
// 覆盖: 能力位门禁(手机 / 局域网浏览器不渲染)、状态点、
//       一步开启并生成二维码、二维码是可直接打开的 /pair 链接、
//       断开 / 停止、深链到设置的远程分区、Esc 关闭
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  RemoteAccessKeyStatus,
  RemoteAccessStatus,
  RemotePairingPayload,
} from '@shared/remote-protocol'

const api = vi.hoisted(() => ({
  status: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  pair: vi.fn(),
  revoke: vi.fn(),
  keyCreate: vi.fn(),
  keyShow: vi.fn(),
  keyRevoke: vi.fn(),
  onShowPanel: vi.fn(),
}))
const navigate = vi.fn()

// 仅 mock useNavigate,MemoryRouter 等其余能力用真实实现
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => navigate }
})
vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    remoteAccess: api,
    remoteAccessEvents: {
      onShowPanel: (callback: (payload: { reason: 'pair' | 'key' }) => void) =>
        api.onShowPanel(callback as never) as () => void,
    },
  }),
}))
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

const pairing: RemotePairingPayload = {
  v: 1,
  relay: 'https://ea.qdzwwqd.top',
  deviceId: 'device-1',
  pub: 'pub',
  eph: 'eph',
  sig: 'sig',
  code: 'secret',
  exp: 1999999999,
}

const NO_KEY: RemoteAccessKeyStatus = {
  present: false,
  relaySupported: null,
  createdAt: null,
  lastUsedAt: null,
}

/** 访问钥匙的载荷:没有 exp(长期有效),kind 标明是钥匙。 */
const keyPayload = {
  v: 1,
  relay: 'https://ea.qdzwwqd.top',
  deviceId: 'device-1',
  pub: 'pub',
  eph: 'eph',
  sig: 'sig',
  code: 'key-secret',
  kind: 'key',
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
    accessKey: NO_KEY,
    controllerViaKey: false,
    ...partial,
  }
}

/** 已生成访问钥匙的在线状态。 */
function withKey(
  partial: Partial<RemoteAccessStatus> = {},
  key: Partial<RemoteAccessKeyStatus> = {},
): RemoteAccessStatus {
  return status({
    ...partial,
    accessKey: {
      present: true,
      relaySupported: true,
      createdAt: Date.parse('2026-12-05T10:00:00+08:00'),
      lastUsedAt: null,
      ...key,
    },
  })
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

  describe('访问钥匙', () => {
    const qrValue = () =>
      screen
        .getByRole('img', { name: 'QR code' })
        .getAttribute('data-qr-value')

    it('还没生成:点「生成访问钥匙」生成并直接出示二维码——长期有效,没有倒计时', async () => {
      let current = status({ pairing, pairingExpiresAt: Date.now() + 60_000 })
      api.status.mockImplementation(async () => current)
      api.keyCreate.mockImplementation(async () => {
        current = withKey({ state: 'pairing' })
        return current
      })
      api.keyShow.mockResolvedValue(keyPayload)
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      fireEvent.click(await screen.findByRole('button', { name: '生成访问钥匙' }))
      await waitFor(() => expect(api.keyCreate).toHaveBeenCalledTimes(1))
      await screen.findByTestId('remote-access-key-qr')
      // 与一次性二维码同一个配对页:载荷放在 fragment 里,kind 标明是钥匙。
      const value = qrValue()!
      expect(value).toMatch(/^https:\/\/ea\.qdzwwqd\.top\/pair#/)
      expect(JSON.parse(Buffer.from(new URL(value).hash.slice(1), 'base64url').toString())).toEqual(
        keyPayload,
      )
      expect(screen.getAllByRole('img', { name: 'QR code' })).toHaveLength(1)
      expect(screen.queryByTestId('remote-access-panel-countdown')).toBeNull()
      expect(screen.getByTestId('remote-access-key-qr').textContent).toContain('作废后')
      expect(screen.getByTestId('remote-access-key-qr').innerHTML).not.toContain('key-secret')
    })

    it('已生成:二维码按需出示、可收起;不出示时界面上没有它', async () => {
      api.status.mockResolvedValue(withKey())
      api.keyShow.mockResolvedValue(keyPayload)
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      fireEvent.click(await screen.findByRole('button', { name: '显示二维码' }))
      await screen.findByTestId('remote-access-key-qr')
      expect(api.keyShow).toHaveBeenCalledTimes(1)
      fireEvent.click(await screen.findByRole('button', { name: '收起二维码' }))
      await waitFor(() => expect(screen.queryByTestId('remote-access-key-qr')).toBeNull())
    })

    it('钥匙二维码摆出来时一次性二维码让位;点「再生成」回到一次性二维码', async () => {
      const paired = { state: 'pairing' as const, pairing, pairingExpiresAt: Date.now() + 60_000 }
      api.status.mockResolvedValue(withKey(paired))
      api.keyShow.mockResolvedValue(keyPayload)
      api.pair.mockResolvedValue(withKey(paired))
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      fireEvent.click(await screen.findByRole('button', { name: '显示二维码' }))
      await screen.findByTestId('remote-access-key-qr')
      expect(screen.queryByTestId('remote-access-panel-countdown')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '再生成' }))
      await screen.findByTestId('remote-access-panel-countdown')
      await waitFor(() => expect(screen.queryByTestId('remote-access-key-qr')).toBeNull())
    })

    it('作废要点两下:第一下只是改成「再点一次确认作废」,第二下才真作废并收起二维码', async () => {
      let current = withKey()
      api.status.mockImplementation(async () => current)
      api.keyShow.mockResolvedValue(keyPayload)
      api.keyRevoke.mockImplementation(async () => {
        current = status({})
        return current
      })
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      fireEvent.click(await screen.findByRole('button', { name: '显示二维码' }))
      await screen.findByTestId('remote-access-key-qr')
      fireEvent.click(screen.getByRole('button', { name: '作废' }))
      expect(await screen.findByRole('button', { name: '再点一次确认作废' })).toBeTruthy()
      expect(api.keyRevoke).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '再点一次确认作废' }))
      await waitFor(() => expect(api.keyRevoke).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.queryByTestId('remote-access-key-qr')).toBeNull())
      expect(await screen.findByRole('button', { name: '生成访问钥匙' })).toBeTruthy()
    })

    it('中继版本过旧:说明原因,不给生成按钮', async () => {
      api.status.mockResolvedValue(status({ accessKey: { ...NO_KEY, relaySupported: false } }))
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      const block = await screen.findByTestId('remote-access-key')
      await waitFor(() => expect(block.textContent).toContain('中继版本过旧'))
      expect(screen.queryByRole('button', { name: '生成访问钥匙' })).toBeNull()
    })

    it('远程访问没在跑时也能先生成钥匙,并提示开启后才能出示二维码', async () => {
      const idle = { enabled: false, state: 'disabled' as const, connectionMode: 'offline' as const }
      let current = status(idle)
      api.status.mockImplementation(async () => current)
      api.keyCreate.mockImplementation(async () => {
        current = withKey(idle, { relaySupported: null })
        return current
      })
      api.keyShow.mockResolvedValue(null)
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      fireEvent.click(await screen.findByRole('button', { name: '生成访问钥匙' }))
      const block = await screen.findByTestId('remote-access-key')
      await waitFor(() => expect(block.textContent).toContain('开启远程访问后'))
      expect(screen.queryByRole('img', { name: 'QR code' })).toBeNull()
      expect((screen.getByRole('button', { name: '显示二维码' }) as HTMLButtonElement).disabled).toBe(
        true,
      )
    })

    it('凭钥匙连上的控制者:状态旁标明', async () => {
      api.status.mockResolvedValue(
        status({ state: 'controlled', controllerEpoch: 2, controllerViaKey: true }),
      )
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      expect(await screen.findByText('凭访问钥匙连接')).toBeTruthy()
    })

    it('「复制链接」把配对链接写进剪贴板', async () => {
      const writeText = vi.fn(async (_text: string) => {})
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
      api.status.mockResolvedValue(withKey())
      api.keyShow.mockResolvedValue(keyPayload)
      renderCenter()
      fireEvent.click(screen.getByRole('button', { name: '远程控制' }))
      fireEvent.click(await screen.findByRole('button', { name: '显示二维码' }))
      fireEvent.click(await screen.findByRole('button', { name: '复制链接' }))
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1))
      expect(writeText.mock.calls[0]![0]).toBe(qrValue())
    })
  })
  describe('对话工具触发出示二维码(remote:show-panel,ADR 0016)', () => {
    type Show = (payload: { reason: 'pair' | 'key' }) => void
    let show: Show | null = null
    let unsubscribe: ReturnType<typeof vi.fn>

    beforeEach(() => {
      show = null
      unsubscribe = vi.fn()
      api.onShowPanel.mockImplementation((callback: Show) => {
        show = callback
        return unsubscribe
      })
    })

    /** 侧栏底部那一处入口:只有它响应主进程的出示请求 */
    function renderTarget(): void {
      render(
        <MemoryRouter>
          <RemoteAccessCenter showPanelRequests />
        </MemoryRouter>,
      )
    }

    it('配对:收到通知就弹开面板,配对二维码(与倒计时)直接在面板里', async () => {
      api.status.mockResolvedValue(
        status({ state: 'pairing', pairing, pairingExpiresAt: Date.now() + 60_000 }),
      )
      renderTarget()
      expect(screen.queryByTestId('remote-access-panel-countdown')).toBeNull()
      await waitFor(() => expect(api.onShowPanel).toHaveBeenCalledTimes(1))
      act(() => show?.({ reason: 'pair' }))
      await screen.findByTestId('remote-access-panel-countdown')
      expect(screen.getByRole('img', { name: 'QR code' }).getAttribute('data-qr-value')).toMatch(
        /^https:\/\/ea\.qdzwwqd\.top\/pair#/,
      )
    })

    it('生成访问钥匙:面板弹开并直接出示钥匙二维码,不用再点一下', async () => {
      api.status.mockResolvedValue(withKey())
      api.keyShow.mockResolvedValue(keyPayload)
      renderTarget()
      await waitFor(() => expect(api.onShowPanel).toHaveBeenCalledTimes(1))
      act(() => show?.({ reason: 'key' }))
      await screen.findByTestId('remote-access-key-qr')
      expect(api.keyShow).toHaveBeenCalledTimes(1)
    })

    it('钥匙还没在状态里到位:等轮询拿到再出示,只出示一次', async () => {
      let current = status({})
      api.status.mockImplementation(async () => current)
      api.keyShow.mockResolvedValue(keyPayload)
      renderTarget()
      await waitFor(() => expect(api.onShowPanel).toHaveBeenCalledTimes(1))
      act(() => show?.({ reason: 'key' }))
      await screen.findByRole('button', { name: '生成访问钥匙' })
      expect(api.keyShow).not.toHaveBeenCalled()
      act(() => {
        current = withKey()
      })
      await screen.findByTestId('remote-access-key-qr')
      await waitFor(() => expect(api.status).toHaveBeenCalled())
      expect(api.keyShow).toHaveBeenCalledTimes(1)
    })

    it('配对的通知不会顺手出示访问钥匙', async () => {
      api.status.mockResolvedValue(
        withKey({ state: 'pairing', pairing, pairingExpiresAt: Date.now() + 60_000 }),
      )
      renderTarget()
      await waitFor(() => expect(api.onShowPanel).toHaveBeenCalledTimes(1))
      act(() => show?.({ reason: 'pair' }))
      await screen.findByTestId('remote-access-panel-countdown')
      expect(api.keyShow).not.toHaveBeenCalled()
    })

    it('设置卡 / 连接中心里的那两处入口不订阅:三处都响应就会各弹一个面板', async () => {
      api.status.mockResolvedValue(status({}))
      renderCenter()
      await waitFor(() => expect(api.status).toHaveBeenCalled())
      expect(api.onShowPanel).not.toHaveBeenCalled()
    })

    it('没有 native-device 能力(手机 / 局域网浏览器)时不订阅', async () => {
      act(() => setWebUiCapabilities(['public-read', 'business-write', 'host-admin']))
      renderTarget()
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(api.onShowPanel).not.toHaveBeenCalled()
    })

    it('入口卸载时取消订阅', async () => {
      api.status.mockResolvedValue(status({}))
      const rendered = render(
        <MemoryRouter>
          <RemoteAccessCenter showPanelRequests />
        </MemoryRouter>,
      )
      await waitFor(() => expect(api.onShowPanel).toHaveBeenCalledTimes(1))
      rendered.unmount()
      expect(unsubscribe).toHaveBeenCalledTimes(1)
    })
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
