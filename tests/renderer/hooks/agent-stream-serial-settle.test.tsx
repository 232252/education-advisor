// batch 128 — 多 Agent 串行分析第二个起输出被截断(settle 快照守卫失效)
// 串行跑 N 个 agent 共用一个 session:第一个结束后 sawEvent=true,
// 第二次 settle() 时 store 里第一个 agent 仍 idle,快照查「任一命中」
// 立即放行 → 后续 agent 输出全丢 UI 假报完成。batch122 守卫只保护首轮。
// 契约: settle(targetAgentId) 只认该 id 的本轮事件与终态。

import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAgentStore } from '../../../src/renderer/stores/agent/store'
import { useAgentStreamOutput } from '../../../src/renderer/hooks/useAgentStreamOutput'

function feed(data: { agentId: string; status: string; output?: string }) {
  act(() => {
    useAgentStore.getState()._handleStatusUpdate(data as never)
  })
}

beforeEach(() => {
  useAgentStore.setState({
    _statusListeners: new Set(),
    agents: [
      { id: 'a', name: 'a', status: 'idle' } as never,
      { id: 'b', name: 'b', status: 'idle' } as never,
    ],
  })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('settle — 串行多代理按目标收尾', () => {
  it('第二个 agent 的 settle 不被第一个的陈旧 idle 放行(缺陷形态: 立即 resolve)', async () => {
    const { result } = renderHook(() => useAgentStreamOutput())
    const session = result.current.startSession({ filter: (id) => id === 'a' || id === 'b' })
    // 第一轮: a running → idle,settle('a') 放行
    feed({ agentId: 'a', status: 'running', output: '甲输出' })
    feed({ agentId: 'a', status: 'idle' })
    await session.settle('a')
    // 第二轮: b 尚未收到 running,store 里 a 仍 idle —
    // settle('b') 不得被 a 的陈旧终态放行
    let settled = false
    const done = session.settle('b').then(() => {
      settled = true
    })
    await act(async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve()
    })
    expect(settled).toBe(false)
    feed({ agentId: 'b', status: 'running', output: '乙输出' })
    feed({ agentId: 'b', status: 'idle' })
    await done
    expect(settled).toBe(true)
    expect(result.current.output).toContain('乙输出')
    act(() => session.finish())
  })

  it('单代理无 target 行为不变(回归锚)', async () => {
    useAgentStore.setState({
      agents: [{ id: 'a', name: 'a', status: 'idle' } as never],
    })
    const { result } = renderHook(() => useAgentStreamOutput())
    const session = result.current.startSession({ filter: (id) => id === 'a' })
    feed({ agentId: 'a', status: 'running', output: '输出' })
    feed({ agentId: 'a', status: 'idle' })
    await expect(session.settle()).resolves.toBeUndefined()
    act(() => session.finish())
  })

  it('目标代理极快完成快照仍放行(回归锚)', async () => {
    const { result } = renderHook(() => useAgentStreamOutput())
    const session = result.current.startSession({ filter: (id) => id === 'a' || id === 'b' })
    feed({ agentId: 'b', status: 'running' })
    feed({ agentId: 'b', status: 'idle' })
    await expect(session.settle('b')).resolves.toBeUndefined()
    act(() => session.finish())
  })
})