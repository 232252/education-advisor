// =============================================================
// ChannelCatalogPanel — 全量渠道目录(只读)
// 锁定:占位渠道可见且状态文案正确;dsh-im 渠道引导回 IM 插件而不是
// 「去配置」;搜索走 filterCatalogManifests;「去配置」回调透传渠道 id。
// =============================================================

import type { ChannelInstanceInfo, ChannelManifest } from '@shared/types'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChannelCatalogPanel } from '../../../../src/renderer/pages/Settings/channels/ChannelCatalogPanel'

const BASE: ChannelManifest = {
  id: 'mqtt',
  label: 'MQTT',
  description: '物联网消息桥',
  icon: 'mqtt',
  category: 'iot',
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
  configSchema: [],
}

const FEISHU: ChannelManifest = {
  ...BASE,
  id: 'feishu',
  label: '飞书',
  description: '企业 IM',
  icon: 'feishu',
  category: 'enterprise-im',
}
const SIP: ChannelManifest = {
  ...BASE,
  id: 'sip',
  label: 'SIP',
  description: '语音网关',
  icon: 'sip',
  category: 'voice',
  catalogStatus: 'later',
  unsupportedReason: '依赖较重',
}
const ONEBOT: ChannelManifest = {
  ...BASE,
  id: 'onebot',
  label: 'OneBot',
  description: 'QQ 机器人协议',
  icon: 'onebot',
  category: 'consumer-im',
  catalogStatus: 'unsupported',
  unsupportedReason: '合规',
}

function instance(manifest: ChannelManifest): ChannelInstanceInfo {
  return {
    manifest,
    configured: false,
    enabled: false,
    status: {
      channel: manifest.id,
      status: 'not-configured',
      processingCount: 0,
      pendingCount: 0,
    },
  }
}

const ALL = [instance(FEISHU), instance(BASE), instance(SIP), instance(ONEBOT)]

afterEach(() => cleanup())

function openPanel(onConfigure = vi.fn()) {
  render(<ChannelCatalogPanel channels={ALL} onConfigure={onConfigure} />)
  fireEvent.click(screen.getByTestId('channel-catalog-toggle'))
  return onConfigure
}

describe('ChannelCatalogPanel', () => {
  it('默认收起,点击后展开目录', () => {
    render(<ChannelCatalogPanel channels={ALL} />)
    expect(screen.queryByTestId('channel-catalog-panel')).toBeNull()
    fireEvent.click(screen.getByTestId('channel-catalog-toggle'))
    expect(screen.getByTestId('channel-catalog-panel')).toBeTruthy()
  })

  it('占位渠道在目录里可见,并带状态徽标与原因', () => {
    openPanel()
    // later 组默认展开
    expect(screen.getByTestId('catalog-item-sip')).toBeTruthy()
    expect(screen.getByText('依赖较重')).toBeTruthy()
    // unsupported 组默认折叠:先看到组标题,展开后才看到条目
    expect(screen.queryByTestId('catalog-item-onebot')).toBeNull()
    fireEvent.click(screen.getByText('不可用'))
    expect(screen.getByTestId('catalog-item-onebot')).toBeTruthy()
    expect(screen.getByText('合规')).toBeTruthy()
  })

  it('dsh-im 接管渠道引导回 IM 插件,不给「去配置」', () => {
    openPanel()
    const feishu = screen.getByTestId('catalog-item-feishu')
    expect(feishu.textContent ?? '').toContain('IM')
    expect(feishu.textContent ?? '').not.toContain('去配置')
  })

  it('本机可配置渠道的「去配置」透传渠道 id', () => {
    const onConfigure = openPanel()
    const mqtt = screen.getByTestId('catalog-item-mqtt')
    const button = mqtt.querySelector('button')
    expect(button).toBeTruthy()
    fireEvent.click(button as HTMLButtonElement)
    expect(onConfigure).toHaveBeenCalledWith('mqtt')
  })

  it('搜索按 filterCatalogManifests 过滤,无匹配时给空态', () => {
    openPanel()
    const input = screen.getByLabelText('搜索渠道')
    fireEvent.change(input, { target: { value: 'mqtt' } })
    expect(screen.getByTestId('catalog-item-mqtt')).toBeTruthy()
    expect(screen.queryByTestId('catalog-item-sip')).toBeNull()

    fireEvent.change(input, { target: { value: 'zzz-not-a-channel' } })
    expect(screen.getByText('没有匹配的渠道')).toBeTruthy()
  })

  it('没有渠道时不渲染任何东西', () => {
    const { container } = render(<ChannelCatalogPanel channels={[]} />)
    expect(container.firstChild).toBeNull()
  })
})
