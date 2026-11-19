// batch 135 — 通知摘要劈开 emoji 代理对
// summarize clean.slice(0,max) 按 UTF-16 截断,第 120 单元恰为高代理时
// 产生孤立代理项(通知乱码)。违反 shared/text-truncate "新代码一律用
// truncateUtf16Safe" 契约(feishu 同型已修)。

import { renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({
    cron: {
      list: vi.fn().mockResolvedValue([]),
      onStatusUpdate: vi.fn(() => () => {}),
    },
  }),
}))

import { useNotificationListener } from '../../../src/renderer/components/notification/useNotificationListener'
import { useAgentStore } from '../../../src/renderer/stores/agent/store'
import { useNotificationStore } from '../../../src/renderer/stores/notificationStore'

const hasLoneSurrogate = (s: string) =>
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

beforeEach(() => {
  useNotificationStore.setState({ notifications: [] } as never)
  useAgentStore.setState({ _statusListeners: new Set(), agents: [] } as never)
})

describe('通知摘要 — 码点安全', () => {
  it('截断边界恰为高代理时整对丢弃(缺陷形态: 孤立代理)', () => {
    renderHook(() => useNotificationListener())
    // 119 个 a + emoji:第 120 单元(下标 119)是高代理
    const output = 'a'.repeat(119) + '😀'.repeat(30)
    useAgentStore.getState()._handleStatusUpdate({
      agentId: 'a1',
      status: 'idle',
      result: { status: 'success', output },
    } as never)
    const items = useNotificationStore.getState().notifications
    expect(items.length).toBeGreaterThan(0)
    const message = items[0]?.message ?? ''
    expect(hasLoneSurrogate(message)).toBe(false)
  })

  it('BMP 长文本截断行为不变(回归锚)', () => {
    renderHook(() => useNotificationListener())
    useAgentStore.getState()._handleStatusUpdate({
      agentId: 'a1',
      status: 'idle',
      result: { status: 'success', output: '长'.repeat(300) },
    } as never)
    const message = useNotificationStore.getState().notifications[0]?.message ?? ''
    expect(message.length).toBeLessThanOrEqual(121)
    expect(hasLoneSurrogate(message)).toBe(false)
  })

  it('短文本原样(回归锚)', () => {
    renderHook(() => useNotificationListener())
    useAgentStore.getState()._handleStatusUpdate({
      agentId: 'a1',
      status: 'idle',
      result: { status: 'success', output: '短输出' },
    } as never)
    expect(useNotificationStore.getState().notifications[0]?.message).toBe('短输出')
  })
})