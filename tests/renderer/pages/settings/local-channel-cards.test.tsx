// =============================================================
// LocalChannelCards / ChannelCard / ChannelConfigPanel — 本机渠道行为
// 锁定:
//  1) configured 来自 list();设置保存后必须重拉,否则「测试连接」永久禁用
//     (旧实现 list() 只在 mount 调一次)。
//  2) 手动连接/断开与测试连接只在 host-admin 下渲染
//     (channels:start/stop/test 是 host-admin,远程角色点下去只会被网关拒绝)。
//  3) isLocalConfigurableChannel 与目录共用 resolveCatalogStatus 单一规则。
// =============================================================

import type { ChannelInstanceInfo, ChannelManifest, UnifiedSettings } from '@shared/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  test: vi.fn(),
  onStatusUpdate: vi.fn(() => () => {}),
  isWebUiRuntime: vi.fn(() => false),
  hostAdmin: true,
}))

vi.mock('../../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    channels: {
      list: mocks.list,
      start: mocks.start,
      stop: mocks.stop,
      test: mocks.test,
      onStatusUpdate: mocks.onStatusUpdate,
      beginLogin: vi.fn(),
      pollLogin: vi.fn(),
      cancelLogin: vi.fn(),
    },
  }),
}))

vi.mock('../../../../src/renderer/lib/runtime-env', () => ({
  isWebUiRuntime: () => mocks.isWebUiRuntime(),
  hasWebUiCapability: (cap: string) => (cap === 'host-admin' ? mocks.hostAdmin : false),
  subscribeWebUiCapabilities: () => () => {},
  getWebUiClientId: () => 'client-1',
}))

vi.mock('../../../../src/renderer/lib/use-web-ui-capability', () => ({
  useWebUiCapability: (cap: string) => (cap === 'host-admin' ? mocks.hostAdmin : false),
}))

import { LocalChannelCards } from '../../../../src/renderer/pages/Settings/channels/LocalChannelCards'

const BASE_MANIFEST: ChannelManifest = {
  id: 'mqtt',
  label: 'MQTT',
  description: '物联网消息桥',
  icon: 'mqtt',
  catalogStatus: 'enabled',
  capabilities: {
    receivesVia: 'mqtt',
    streamingKind: 'none',
    canSendCard: false,
    maxTextLength: null,
    replyWindowMs: null,
    streamWindowMs: null,
    pushPolicy: 'free',
    receivesFiles: false,
  },
  configSchema: [{ name: 'host', label: 'Broker 主机', type: 'string', required: true }],
}

const FEISHU_MANIFEST: ChannelManifest = {
  ...BASE_MANIFEST,
  id: 'feishu',
  label: '飞书',
  description: '聊天',
  icon: 'feishu',
  catalogStatus: undefined,
  configSchema: [],
}

const SIP_MANIFEST: ChannelManifest = {
  ...BASE_MANIFEST,
  id: 'sip',
  label: 'SIP',
  catalogStatus: 'later',
  unsupportedReason: '依赖较重',
}

function instance(
  manifest: ChannelManifest,
  overrides: Partial<ChannelInstanceInfo> = {},
): ChannelInstanceInfo {
  return {
    manifest,
    configured: false,
    enabled: true,
    status: {
      channel: manifest.id,
      status: 'not-configured',
      processingCount: 0,
      pendingCount: 0,
    },
    ...overrides,
  }
}

function settingsWith(channels: Record<string, unknown>): UnifiedSettings {
  return { channels } as unknown as UnifiedSettings
}

const noopSave = () => {}

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.list.mockReset()
  mocks.start.mockReset()
  mocks.stop.mockReset()
  mocks.test.mockReset()
  mocks.isWebUiRuntime.mockReturnValue(false)
  mocks.hostAdmin = true
  mocks.list.mockResolvedValue([instance(FEISHU_MANIFEST), instance(BASE_MANIFEST)])
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('本机渠道卡片', () => {
  it('只显示插件没有的渠道', async () => {
    render(<LocalChannelCards settings={settingsWith({ mqtt: { host: '' } })} onSave={noopSave} />)
    await flush()
    expect(screen.getByText('MQTT')).toBeTruthy()
    expect(screen.queryByText('飞书')).toBeNull()
  })

  it('later 状态的占位渠道不出现在本机渠道里', async () => {
    mocks.list.mockResolvedValue([instance(BASE_MANIFEST), instance(SIP_MANIFEST)])
    render(<LocalChannelCards settings={settingsWith({})} onSave={noopSave} />)
    await flush()
    expect(screen.getByText('MQTT')).toBeTruthy()
    expect(screen.queryByText('SIP')).toBeNull()
  })

  it('渠道设置保存后重拉列表(去抖),让 configured 跟上真实状态', async () => {
    const { rerender } = render(
      <LocalChannelCards settings={settingsWith({ mqtt: { host: '' } })} onSave={noopSave} />,
    )
    await flush()
    expect(mocks.list).toHaveBeenCalledTimes(1)

    // deepSet 沿路径重建对象 → settings.channels 引用变化
    rerender(
      <LocalChannelCards settings={settingsWith({ mqtt: { host: 'a' } })} onSave={noopSave} />,
    )
    await flush()
    expect(mocks.list).toHaveBeenCalledTimes(1) // 还没到去抖窗口
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await flush()
    expect(mocks.list).toHaveBeenCalledTimes(2)
  })

  it('非渠道设置变更不触发重拉', async () => {
    const base = settingsWith({ mqtt: { host: 'a' } })
    const { rerender } = render(<LocalChannelCards settings={base} onSave={noopSave} />)
    await flush()
    expect(mocks.list).toHaveBeenCalledTimes(1)

    // 同一 channels 引用(其它路径保存不会重建它)
    const next = { ...base, feishu: { appId: 'cli_x' } } as unknown as UnifiedSettings
    rerender(<LocalChannelCards settings={next} onSave={noopSave} />)
    await act(async () => {
      vi.advanceTimersByTime(300)
    })
    await flush()
    expect(mocks.list).toHaveBeenCalledTimes(1)
  })

  it('已连接时给「断开」,未连接且已配置启用时给「连接」', async () => {
    mocks.list.mockResolvedValue([
      instance(BASE_MANIFEST, {
        configured: true,
        status: {
          channel: 'mqtt',
          status: 'connected',
          processingCount: 0,
          pendingCount: 0,
          connectedAt: 1,
        },
      }),
    ])
    render(<LocalChannelCards settings={settingsWith({})} onSave={noopSave} />)
    await flush()
    expect(screen.getByTestId('channel-stop')).toBeTruthy()
    expect(screen.queryByTestId('channel-start')).toBeNull()
  })

  it('未配置时不出现连接按钮', async () => {
    mocks.list.mockResolvedValue([instance(BASE_MANIFEST, { configured: false })])
    render(<LocalChannelCards settings={settingsWith({})} onSave={noopSave} />)
    await flush()
    expect(screen.queryByTestId('channel-start')).toBeNull()
    expect(screen.queryByTestId('channel-stop')).toBeNull()
  })

  it('无 host-admin 能力时不渲染连接动作与测试连接按钮', async () => {
    mocks.isWebUiRuntime.mockReturnValue(true)
    mocks.hostAdmin = false
    mocks.list.mockResolvedValue([
      instance(BASE_MANIFEST, {
        configured: true,
        status: {
          channel: 'mqtt',
          status: 'connected',
          processingCount: 0,
          pendingCount: 0,
          connectedAt: 1,
        },
      }),
    ])
    render(<LocalChannelCards settings={settingsWith({})} onSave={noopSave} />)
    await flush()
    expect(screen.queryByTestId('channel-stop')).toBeNull()
    expect(screen.queryByText('测试连接')).toBeNull()
  })

  it('首次加载失败时给出可重试提示，而不是整块静默消失', async () => {
    mocks.list.mockRejectedValueOnce(new Error('ipc down'))
    render(<LocalChannelCards settings={settingsWith({})} onSave={noopSave} />)
    await flush()
    // 加载失败必须可见：否则用户既看不到渠道也不知道是加载出了问题
    expect(screen.getByTestId('channel-list-retry')).toBeTruthy()

    mocks.list.mockResolvedValue([instance(BASE_MANIFEST)])
    fireEvent.click(screen.getByTestId('channel-list-retry'))
    await flush()
    expect(screen.getByText('MQTT')).toBeTruthy()
    expect(screen.queryByTestId('channel-list-retry')).toBeNull()
  })

  it('真的没有渠道时整块不渲染', async () => {
    mocks.list.mockResolvedValue([])
    render(<LocalChannelCards settings={settingsWith({})} onSave={noopSave} />)
    await flush()
    expect(screen.queryByTestId('channel-list-retry')).toBeNull()
    expect(screen.queryByTestId('channel-catalog-toggle')).toBeNull()
  })
})
