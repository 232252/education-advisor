// =============================================================
// batch 44 — agent-runner 排队期不得串入前序运行增量(隐私泄漏)
// listener 在 runAgent(内部 enqueue)之前订阅 agentEvents;同 agent
// 有前序运行时,本次排队期间前序运行的 running/output 增量被累进 acc
// 并经 onChunk 推给渠道用户(他人对话串入本回复)。
// 契约: 本次运行只收集属于自己的增量,排队期前序运行增量不推给用户。
// 模拟真实排队: 订阅前前序运行已登记 runId;runAgent await 期间先发
// 前序增量(带前序 runId),再登记本次 runId 发本次增量。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  runAgent: vi.fn(),
  listAgents: vi.fn(),
  getHistory: vi.fn(() => []),
  sendToRenderer: vi.fn(),
}))

vi.mock('../../src/main/utils/logger', () => ({ log: vi.fn() }))
vi.mock('../../src/main/ipc/broadcast', () => ({ sendToRenderer: mocks.sendToRenderer }))
vi.mock('../../src/main/services/agent-service', () => ({
  agentService: {
    runAgent: mocks.runAgent,
    listAgents: mocks.listAgents,
    getHistory: mocks.getHistory,
  },
}))

import {
  clearActiveRunId,
  sendAgentStatus,
  setActiveRunId,
} from '../../src/main/services/agent/status-tracking'
import { runAgentStreaming } from '../../src/main/services/channels/bridge/agent-runner'

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => (resolve = r))
  return { promise, resolve }
}

async function flush() {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.listAgents.mockReturnValue([{ id: 'main', enabled: true }])
})

describe('runAgentStreaming — 排队期运行隔离', () => {
  it('排队期前序运行的增量不推给本次用户,本次增量正常收集', async () => {
    const gate = deferred<{ status: string; output: string }>()
    // 前序运行 run-A 已在途(订阅前登记),本次 run-B 排队
    setActiveRunId('main', 'run-A')
    mocks.runAgent.mockImplementation(async () => {
      // 排队期: 前序 run-A 仍在产出增量
      sendAgentStatus(undefined, 'main', 'running', { output: '前序隐私内容' })
      await flush()
      // 前序完成,本次 run-B 出队开始
      clearActiveRunId('main')
      setActiveRunId('main', 'run-B')
      sendAgentStatus(undefined, 'main', 'running', { output: '本次回复' })
      await flush()
      clearActiveRunId('main')
      return gate.promise
    })

    const chunks: string[] = []
    const p = runAgentStreaming('prompt', null, (text) => chunks.push(text))
    await flush()
    gate.resolve({ status: 'success', output: '本次回复' })
    await p

    // 前序运行的隐私内容不得出现在本次用户的流式回复里
    expect(chunks.some((c) => c.includes('前序隐私内容'))).toBe(false)
    // 本次运行的增量正常收集
    expect(chunks.some((c) => c.includes('本次回复'))).toBe(true)
  })

  it('无前序运行时本次增量正常收集(回归锚)', async () => {
    const gate = deferred<{ status: string; output: string }>()
    mocks.runAgent.mockImplementation(async () => {
      setActiveRunId('main', 'run-S')
      sendAgentStatus(undefined, 'main', 'running', { output: '单独运行内容' })
      await flush()
      clearActiveRunId('main')
      return gate.promise
    })
    const chunks: string[] = []
    const p = runAgentStreaming('prompt', null, (text) => chunks.push(text))
    await flush()
    gate.resolve({ status: 'success', output: '单独运行内容' })
    await p
    expect(chunks.some((c) => c.includes('单独运行内容'))).toBe(true)
  })
})