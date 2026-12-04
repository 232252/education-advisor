// =============================================================
// 连接中心(2026-09-13) — 面板渲染/动作矩阵/WebUI 状态机/QrCode/Section 锚点揭示
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

vi.mock('../../../src/renderer/stores/toastStore', async () =>
  (await import('../helpers/mock-toast')).mockToastStore,
)

const dshImOpen = vi.fn()
const dshImStop = vi.fn()

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    dshIm: {
      open: () => dshImOpen(),
      stop: () => dshImStop(),
      onClosed: () => () => {},
      onProgress: () => () => {},
    },
    channels: {
      list: async () => [],
      onStatusUpdate: () => () => {},
    },
    remoteAccess: {
      status: async () => ({
        enabled: true,
        state: 'online',
        relayUrl: 'https://ea.qdzwwqd.top',
        deviceId: 'device-1',
        pairing: null,
        pairingExpiresAt: null,
        controllerEpoch: null,
        connectionMode: 'offline',
        error: null,
      }),
      start: async () => {},
      stop: async () => {},
      pair: async () => {},
      revoke: async () => {},
    },
  }),
}))

import { setWebUiCapabilities } from '../../../src/renderer/lib/runtime-env'

import { ConnectionCenter } from '../../../src/renderer/components/connection-center/ConnectionCenter'
import {
  computePanelBox,
  ConnectionCenterPanel,
} from '../../../src/renderer/components/connection-center/ConnectionCenterPanel'
import { requestOpenConnectionCenter } from '../../../src/renderer/components/connection-center/open-connection-center'
import { QrCode } from '../../../src/renderer/components/connection-center/QrCode'
import { ChannelCard } from '../../../src/renderer/pages/Settings/channels/ChannelCard'
import { Section } from '../../../src/renderer/pages/Settings/components/Section'
import type { ChannelInstanceInfo } from '@shared/types'

function mkInstance(
  id: string,
  label: string,
  status: string,
  extra: Record<string, unknown> = {},
): ChannelInstanceInfo {
  return {
    manifest: {
      id,
      label,
      description: `${label} 渠道`,
      icon: id,
      capabilities: {},
      configSchema: [],
    },
    configured: true,
    enabled: true,
    status: {
      channel: id,
      status,
      processingCount: 0,
      pendingCount: 0,
    },
    ...extra,
  } as unknown as ChannelInstanceInfo
}

function renderPanel() {
  const anchor = document.createElement('div')
  return render(
    <MemoryRouter initialEntries={['/']}>
      <ConnectionCenterPanel
        onClose={vi.fn()}
        anchorRef={{ current: anchor }}
        panelRef={{ current: null }}
      />
    </MemoryRouter>,
  )
}

describe('QrCode(uqr 封装)', () => {
  afterEach(cleanup)

  it('渲染白底 SVG 二维码', () => {
    const { container } = render(<QrCode value="https://192.168.1.5:18765/?k=fixture" />)
    const svg = container.querySelector('svg')
    expect(svg).not.toBeNull()
    expect(container.querySelector('rect[fill="white"]')).not.toBeNull()
  })
})

describe('computePanelBox', () => {
  function anchorBesideSidebar(sidebarRight: number): HTMLButtonElement {
    const aside = document.createElement('aside')
    const button = document.createElement('button')
    aside.appendChild(button)
    const box = (right: number) => ({
      x: 0,
      y: 0,
      width: right,
      height: 40,
      top: 0,
      left: 0,
      bottom: 40,
      right,
      toJSON() {
        return {}
      },
    })
    aside.getBoundingClientRect = () => box(sidebarRight)
    button.getBoundingClientRect = () => box(sidebarRight)
    return button
  }

  it('侧栏旁边不够官方左右栏时铺满窗口', () => {
    const anchor = anchorBesideSidebar(240)
    const narrow = computePanelBox(anchor, { width: 1024, height: 640 })
    expect(narrow.left).toBe(8)
    expect(narrow.width).toBeGreaterThanOrEqual(860)

    const wide = computePanelBox(anchor, { width: 1400, height: 900 })
    expect(wide.left).toBe(248)
    expect(wide.width).toBe(1144)
    expect(wide.top + wide.height).toBe(892)
  })

  it('窗口比最小尺寸更小时贴住窗口，关闭按钮留在屏幕里', () => {
    const anchor = anchorBesideSidebar(240)
    const box = computePanelBox(anchor, { width: 400, height: 320 })
    expect(box.left).toBe(8)
    expect(box.top).toBe(8)
    expect(box.left + box.width).toBe(392)
    expect(box.top + box.height).toBe(312)
    expect(box.width).toBeLessThan(480)
    expect(box.height).toBeLessThan(420)
  })
})

/** 模拟 iframe 导航到一份纯文本文档(上游 401 / 代理 502 在 Chromium 里就是这样呈现的)。 */
function loadPlainText(frame: HTMLIFrameElement, text: string): void {
  const doc = document.implementation.createHTMLDocument('')
  const pre = doc.createElement('pre')
  pre.textContent = text
  doc.body.appendChild(pre)
  Object.defineProperty(doc, 'contentType', { value: 'text/plain', configurable: true })
  Object.defineProperty(frame, 'contentDocument', { value: doc, configurable: true })
  fireEvent.load(frame)
}

describe('ConnectionCenterPanel', () => {
  beforeEach(() => {
    dshImOpen.mockReset().mockResolvedValue({ ok: true, url: '/im/' })
    dshImStop.mockReset().mockResolvedValue({ ok: true })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 40,
      y: 80,
      width: 900,
      height: 640,
      top: 80,
      left: 40,
      bottom: 720,
      right: 940,
      toJSON() {
        return {}
      },
    })
  })
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('打开固定同源 iframe，不测量坐标也不读取 token', async () => {
    renderPanel()
    expect(await screen.findByText('连接中心')).not.toBeNull()
    expect(screen.getByRole('button', { name: '数据同步' })).not.toBeNull()
    expect(screen.queryByText('左侧选择平台完成登录')).toBeNull()
    const frame = await screen.findByTitle('dsh-im')
    expect(frame.getAttribute('src')).toBe('/im/')
    expect(frame.getAttribute('src')).not.toContain('token')
    expect(dshImOpen).toHaveBeenCalledTimes(1)
  })

  it('resize 不重复调用 open 或依赖 WebContentsView 坐标', async () => {
    renderPanel()
    await screen.findByTitle('dsh-im')
    fireEvent(window, new Event('resize'))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(dshImOpen).toHaveBeenCalledTimes(1)
  })

  it('宿主没起来时显示错误，并可重试', async () => {
    dshImOpen.mockResolvedValueOnce({ ok: false, error: 'dsh 还没装好' })
    renderPanel()
    expect(await screen.findByText('dsh 还没装好')).not.toBeNull()
    dshImOpen.mockResolvedValueOnce({ ok: true, url: '/im/' })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByTitle('dsh-im')
    expect(dshImOpen).toHaveBeenCalledTimes(2)
    expect(screen.queryByText('dsh 还没装好')).toBeNull()
    // 宿主就绪时 open() 会直接返回同一个地址，换不出新的会话；重试必须先停再开。
    expect(dshImStop).toHaveBeenCalledTimes(1)
  })

  it('iframe 里是上游的鉴权失败文本时，改显中文提示并可重试，不把英文原文留在面板里', async () => {
    renderPanel()
    const frame = await screen.findByTitle('dsh-im')
    loadPlainText(frame, 'dsh web authentication required; reopen the URL printed by dsh web.\n')
    expect(await screen.findByText(/登录状态已失效/)).not.toBeNull()
    expect(screen.queryByTitle('dsh-im')).toBeNull()
    expect(screen.getByTestId('dsh-im-frame-error').textContent).toContain('authentication required')

    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(dshImStop).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(dshImOpen).toHaveBeenCalledTimes(2))
    await screen.findByTitle('dsh-im')
    expect(screen.queryByText(/登录状态已失效/)).toBeNull()
  })

  it('正常加载出页面时不误报', async () => {
    renderPanel()
    const frame = await screen.findByTitle('dsh-im')
    const doc = document.implementation.createHTMLDocument('')
    doc.body.appendChild(doc.createElement('div'))
    Object.defineProperty(frame, 'contentDocument', { value: doc, configurable: true })
    fireEvent.load(frame)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText(/登录状态已失效/)).toBeNull()
    expect(screen.queryByTestId('dsh-im-frame-error')).toBeNull()
  })
})

describe('ConnectionCenter', () => {
  beforeEach(() => {
    dshImOpen.mockReset().mockResolvedValue({ ok: true, url: '/im/' })
  })
  afterEach(cleanup)

  it('设置页可以唤起同一块 IM 面板', async () => {
    render(
      <MemoryRouter>
        <ConnectionCenter />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('connection-center-panel')).toBeNull()
    requestOpenConnectionCenter()
    expect(await screen.findByTestId('connection-center-panel')).not.toBeNull()
  })

  it('旧频道报错不会在入口上亮红点', async () => {
    render(
      <MemoryRouter>
        <ConnectionCenter />
      </MemoryRouter>,
    )
    expect(screen.queryByRole('status', { name: '错误' })).toBeNull()
    expect(screen.getByRole('button', { name: '连接中心' })).not.toBeNull()
  })

  it('标题栏的手机图标:弹层里的点击和 Esc 不会把连接中心一起关掉;点外面才都关', async () => {
    // 桌面主窗口持有 native-device:弹窗标题栏才放手机图标。
    act(() => setWebUiCapabilities(['public-read', 'business-write', 'host-admin', 'native-device']))
    render(
      <MemoryRouter>
        <ConnectionCenter />
      </MemoryRouter>,
    )
    requestOpenConnectionCenter()
    await screen.findByTestId('connection-center-panel')
    // 入口在标题栏「数据同步」左边,且不在侧栏那个入口的容器里(免得点它被当成点外面)。
    const panel = screen.getByTestId('connection-center-panel')
    const headerButtons = panel.querySelectorAll('button')
    const phone = [...headerButtons].find((button) => button.getAttribute('aria-label') === '远程控制')
    expect(phone).not.toBeNull()
    fireEvent.click(phone as HTMLButtonElement)
    const remotePanel = await screen.findByTestId('remote-access-panel')
    expect(panel.contains(remotePanel)).toBe(false)

    // 在远程弹层里按下:不算点了连接中心的外面。
    fireEvent.mouseDown(remotePanel)
    expect(screen.getByTestId('connection-center-panel')).not.toBeNull()
    // Esc 只关最上层的远程弹层(按键从弹层里的焦点元素冒泡上来,
    // 连接中心自己的 Esc 监听在 document 上,不能被同一下按键触发)。
    fireEvent.keyDown(remotePanel, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('remote-access-panel')).toBeNull())
    expect(screen.getByTestId('connection-center-panel')).not.toBeNull()
    // 再按一次 Esc 才轮到连接中心。
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('connection-center-panel')).toBeNull())
    act(() => setWebUiCapabilities([]))
  })

  it('手机 / 局域网浏览器(没有 native-device)打开连接中心,标题栏不放手机图标', async () => {
    act(() => setWebUiCapabilities(['public-read', 'business-write']))
    render(
      <MemoryRouter>
        <ConnectionCenter />
      </MemoryRouter>,
    )
    requestOpenConnectionCenter()
    const panel = await screen.findByTestId('connection-center-panel')
    expect(panel.querySelector('[data-testid="remote-access-entry"]')).toBeNull()
    act(() => setWebUiCapabilities([]))
  })
})

describe('ChannelCard 运行时长(§10.6)', () => {
  afterEach(cleanup)

  function renderCard(status: Record<string, unknown>) {
    const info = mkInstance('feishu', '飞书机器人', 'connected', { status })
    return render(
      <ChannelCard info={info} expanded={false} onToggleExpand={() => {}} onSave={() => {}} />,
    )
  }

  it('connected 且有 connectedAt → 显示「已运行 …」', () => {
    renderCard({
      channel: 'feishu',
      status: 'connected',
      processingCount: 0,
      pendingCount: 0,
      connectedAt: Date.now() - (2 * 60 + 5) * 60_000,
    })
    expect(screen.getByText(/已运行 2 小时 5 分/)).not.toBeNull()
  })

  it('无 connectedAt(未连接过) → 不显示时长', () => {
    renderCard({ channel: 'feishu', status: 'connected', processingCount: 0, pendingCount: 0 })
    expect(screen.queryByText(/已运行/)).toBeNull()
  })
})

describe('Section 锚点揭示', () => {
  afterEach(cleanup)

  it('hash 命中 id 时自动展开', () => {
    render(
      <MemoryRouter initialEntries={['/settings#connection']}>
        <Section id="connection" title="连接中心">
          <div>内容</div>
        </Section>
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: /连接中心/ }).getAttribute('aria-expanded')).toBe(
      'true',
    )
    expect(screen.getByText('内容')).not.toBeNull()
  })

  it('hash 未命中保持折叠(其余 Section 行为零变化)', () => {
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <Section id="connection" title="连接中心">
          <div>内容</div>
        </Section>
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: /连接中心/ }).getAttribute('aria-expanded')).toBe(
      'false',
    )
    expect(screen.queryByText('内容')).toBeNull()
  })
})
