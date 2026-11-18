// =============================================================
// batch 36 — settle 须查当前状态快照(极快完成不挂满封顶)
// agent 极快完成,终态事件先于 settle 订阅到达 → 无快照检查,
// settle 挂满 120s 封顶。契约: settle 时 agent 已终态则立即放行。
// batch122 细化: 终态事件须经收集订阅到达(本轮已见)才承认快照 —
// 上一轮残留的陈旧 idle 不得提前放行(见 agent-stream-stale-snapshot)。
// =============================================================

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeAgent } from '../__fixtures__/make'

vi.mock('../../../src/renderer/lib/ipc-client', () => ({
  getAPI: () => ({ agent: { onStatusUpdate: vi.fn(() => () => {}) } }),
}))

import { useAgentStreamOutput } from '../../../src/renderer/hooks/useAgentStreamOutput'
import { useAgentStore } from '../../../src/renderer/stores/agent/store'

beforeEach(() => {
  useAgentStore.setState({
    agents: [makeAgent({ id: 'a1', status: 'idle' })],
    _statusListeners: new Set(),
  } as never)
})

describe('useAgentStreamOutput.settle — 状态快照', () => {
  it('agent 已终态(idle)时 settle 立即放行,不挂满封顶', async () => {
    const { result } = renderHook(() => useAgentStreamOutput())
    let session: ReturnType<typeof result.current.startSession>
    act(() => {
      session = result.current.startSession({ filter: (id) => id === 'a1' })
    })
    // batch122: 终态事件经收集订阅到达(极快完成,先于 settle 订阅) —
    // 本轮已见事件,快照兜底承认终态
    act(() => {
      useAgentStore.getState()._handleStatusUpdate({ agentId: 'a1', status: 'idle' } as never)
    })
    // agent 已 idle(终态先于 settle 到达),settle 应立即 resolve
    let settled = false
    act(() => {
      void session!.settle().then(() => {
        settled = true
      })
    })
    // 不推进定时器,仅微任务即应放行
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(settled).toBe(true)
    act(() => {
      session!.finish()
    })
  })
})