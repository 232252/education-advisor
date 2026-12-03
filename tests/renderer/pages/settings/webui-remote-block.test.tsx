// =============================================================
// 「本机 WebUI 与远程访问」设置卡的结构 + Section 的子锚点 / 操作区
// =============================================================

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useNavigate } from 'react-router-dom'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// jsdom 没有实现 scrollIntoView;Section 的锚点揭示会调它,这里记下滚动目标的 id。
const scrolled: string[] = []
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.id)
  }
})
afterAll(() => {
  delete (HTMLElement.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView
})
beforeEach(() => {
  scrolled.length = 0
})

const api = vi.hoisted(() => ({
  remoteStatus: vi.fn(),
  remoteStart: vi.fn(),
  remoteStop: vi.fn(),
  remotePair: vi.fn(),
  remoteRevoke: vi.fn(),
  webUiStatus: vi.fn(),
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    sys: {
      getWebUiStatus: api.webUiStatus,
      openWebUi: async () => ({ success: true }),
      regenerateWebUiToken: async () => ({ success: true }),
    },
    remoteAccess: {
      status: api.remoteStatus,
      start: api.remoteStart,
      stop: api.remoteStop,
      pair: api.remotePair,
      revoke: api.remoteRevoke,
    },
  }),
}))
vi.mock('../../../../src/renderer/stores/toastStore', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

import { setWebUiCapabilities } from '../../../../src/renderer/lib/runtime-env'
import {
  Section,
  SubBlock,
} from '../../../../src/renderer/pages/Settings/components'
import { WebUiSection } from '../../../../src/renderer/pages/Settings/sections/WebUiSection'

const HOST_CAPABILITIES = ['public-read', 'business-write', 'host-admin', 'native-device']

const settings = {
  general: {
    webUiMode: 'off',
    webUiPort: 18765,
    webUiProtocol: 'https',
    webUiBind: 'lan',
    webUiIpv6: true,
    webUiTlsCertPath: '',
    webUiTlsKeyPath: '',
    webUiScheduleDays: [1, 2, 3, 4, 5],
    webUiScheduleStart: '08:00',
    webUiScheduleEnd: '22:00',
    remoteAccessEnabled: false,
    remoteRelaySelfHosted: false,
    remoteRelayUrl: 'https://ea.qdzwwqd.top',
    remoteAccessAllowRelay: true,
  },
} as unknown as Parameters<typeof WebUiSection>[0]['settings']

function grant(...capabilities: string[]): void {
  setWebUiCapabilities(capabilities)
}

describe('WebUiSection — 局域网访问 + 远程访问两块', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    grant(...HOST_CAPABILITIES)
  })
  afterEach(() => {
    cleanup()
    grant()
  })

  it('桌面:卡片里分「局域网访问」「远程访问」两块，远程块带锚点 remote 与自部署开关', async () => {
    render(
      <MemoryRouter initialEntries={['/settings#webui']}>
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    expect(await screen.findByText('局域网访问', { selector: 'h3' })).not.toBeNull()
    expect(screen.getByText('远程访问（手机 / 外网）', { selector: 'h3' })).not.toBeNull()
    expect(document.getElementById('webui-lan')).not.toBeNull()
    expect(document.getElementById('remote')).not.toBeNull()
    // 上半块的原字段都还在。
    for (const label of ['开关', '端口', '状态', '协议', '访问范围', 'IPv6', '访问令牌', '认证方式']) {
      expect(screen.getByText(label, { selector: 'span' })).not.toBeNull()
    }
    // 自部署开关默认关:显示官方中继地址而不是输入框。
    const toggle = screen.getByRole('switch', { name: '自部署中继' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByTestId('remote-relay-official').textContent).toBe('https://ea.qdzwwqd.top')
    await waitFor(() => expect(api.remoteStatus).toHaveBeenCalled())
  })

  it('手机 / 局域网浏览器(没有 native-device):不出远程块，也不轮询', async () => {
    grant('public-read', 'business-write', 'host-admin')
    render(
      <MemoryRouter initialEntries={['/settings#webui']}>
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    await screen.findByText('局域网访问', { selector: 'h3' })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(document.getElementById('remote')).toBeNull()
    expect(screen.queryByRole('switch', { name: '自部署中继' })).toBeNull()
    expect(api.remoteStatus).not.toHaveBeenCalled()
  })

  it('深链 #remote 直接展开本卡(不必先展开再找)', async () => {
    render(
      <MemoryRouter initialEntries={['/settings#remote']}>
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('remote-access-section')).not.toBeNull()
    expect(document.getElementById('remote')).not.toBeNull()
  })

  it('已经在 #remote 的地址上时再深链一次(手机图标弹层的「远程访问设置」)仍会展开', async () => {
    let navigate!: (to: string) => void
    const Driver = () => {
      navigate = useNavigate()
      return null
    }
    render(
      <MemoryRouter initialEntries={['/settings#remote']}>
        <Driver />
        <WebUiSection settings={settings} onSave={() => {}} />
      </MemoryRouter>,
    )
    expect(await screen.findByTestId('remote-access-section')).not.toBeNull()
    // 手动收起后,地址栏里仍是 #remote。
    fireEvent.click(screen.getByRole('button', { name: /本机 WebUI/ }))
    expect(screen.queryByTestId('remote-access-section')).toBeNull()
    // 同一条深链再走一次:hash 没变,但必须重新展开。
    act(() => navigate('/settings#remote'))
    expect(await screen.findByTestId('remote-access-section')).not.toBeNull()
  })
})

describe('Section — 子锚点与操作区', () => {
  afterEach(cleanup)

  it('anchorIds 命中时展开并滚到子块；操作区渲染在折叠按钮外面', async () => {
    const onAction = vi.fn()
    render(
      <MemoryRouter initialEntries={['/settings#remote']}>
        <Section
          id="webui"
          anchorIds={['remote', 'other']}
          title="卡片"
          actions={
            <button type="button" onClick={onAction}>
              操作
            </button>
          }
        >
          <SubBlock id="remote" title="远程">
            <div>内容</div>
          </SubBlock>
        </Section>
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: /卡片/ }).getAttribute('aria-expanded')).toBe('true')
    const action = screen.getByRole('button', { name: '操作' })
    // 按钮里不能再套按钮:操作区不是折叠按钮的后代。
    expect(screen.getByRole('button', { name: /卡片/ }).contains(action)).toBe(false)
    fireEvent.click(action)
    expect(onAction).toHaveBeenCalledTimes(1)
    // 滚动目标是子块本身,不是整张卡。
    await waitFor(() => expect(scrolled.length).toBeGreaterThan(0))
    expect(scrolled.every((id) => id === 'remote')).toBe(true)
    // 点折叠按钮(收起)不会误触操作。
    fireEvent.click(screen.getByRole('button', { name: /卡片/ }))
    expect(onAction).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('内容')).toBeNull()
  })

  it('hash 没命中任何锚点时保持折叠', () => {
    render(
      <MemoryRouter initialEntries={['/settings#elsewhere']}>
        <Section id="webui" anchorIds={['remote']} title="卡片">
          <div>内容</div>
        </Section>
      </MemoryRouter>,
    )
    expect(screen.getByRole('button', { name: /卡片/ }).getAttribute('aria-expanded')).toBe(
      'false',
    )
    expect(screen.queryByText('内容')).toBeNull()
  })
})
