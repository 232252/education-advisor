// batch 122 — settle() 被上一轮陈旧 idle 快照提前放行
// runManual「已启动即 resolve」,新一轮 running 事件未到达时 store 仍是
// 上一轮的 idle → settle 快照分支立即放行,输出截断为空 UI 假报已生成。
// 修复: 快照放行仅在收集期已见过本轮事件时生效,否则等事件驱动。

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../src/renderer/stores/agent/store'
import { useAgentStreamOutput } from '../../../src/renderer/hooks/useAgentStreamOutput'

function feed(data: { agentId: string; status: string; output?: string; error?: string }) {
  act(() => {
    useAgentStore.getState()._handleStatusUpdate(data as never)
  })
}

beforeEach(() => {
  useAgentStore.setState({ _statusListeners: new Set(), agents: [] })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('settle — 陈旧快照不得提前放行', () => {
  it('上一轮 idle 残留时 settle 等待本轮 running→idle(缺陷形态: 立即放行)', async () => {
    // 预置上一轮结束后的 idle 状态
    useAgentStore.setState({
      agents: [{ id: 'main', name: 'main', status: 'idle' } as never],
    })
    const { result } = renderHook(() => useAgentStreamOutput())
    const session = result.current.startSession({ filter: (id) => id === 'main' })
    let settled = false
    const done = session.settle().then(() => {
      settled = true
    })
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(settled).toBe(false)
    // 本轮 running 到达后再 idle 才放行
    feed({ agentId: 'main', status: 'running', output: '本轮输出' })
    feed({ agentId: 'main', status: 'idle' })
    await done
    expect(settled).toBe(true)
    expect(result.current.output).toContain('本轮输出')
    act(() => session.finish())
  })

  it('收集期已见事件时快照兜底仍生效(极快完成回归锚)', async () => {
    // 预置 running 列表 — _handleStatusUpdate 只更新已存在的 agent,
    // 事件先到时终态须真实落 store 快照才可达
    useAgentStore.setState({
      agents: [{ id: 'main', name: 'main', status: 'running' } as never],
    })
    const { result } = renderHook(() => useAgentStreamOutput())
    const session = result.current.startSession({ filter: (id) => id === 'main' })
    // 事件先到(收集订阅已见),settle 订阅前终态已落 store
    feed({ agentId: 'main', status: 'idle' })
    const done = session.settle()
    await expect(done).resolves.toBeUndefined()
    act(() => session.finish())
  })

  it('无预置状态时事件驱动照常(回归锚)', async () => {
    const { result } = renderHook(() => useAgentStreamOutput())
    const session = result.current.startSession({ filter: (id) => id === 'main' })
    const done = session.settle()
    feed({ agentId: 'main', status: 'error', error: 'boom' })
    await expect(done).resolves.toBeUndefined()
    act(() => session.finish())
  })
})