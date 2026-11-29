// =============================================================
// batch 275 — 智能体提问的 IPC(ipc/agent-question-handlers.ts)边界测试(此前整份没盖)
//
// 用真的 agent-question 服务走完整回路:运行时提问 → 推给界面 → 界面回传 → 归一后交还运行时。
// 契约(与服务层一致):取消绝不等于同意;形状不对的回传按取消处理,不编造答案。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as IPC from '@shared/ipc-channels'
import type { AgentQuestionResult } from '../../src/main/services/dsh/agent-question'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

const mocks = vi.hoisted(() => ({
  sent: [] as Array<{ channel: string; payload: { requestId: string } }>,
  win: { isDestroyed: vi.fn(() => false) },
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler)
    }),
    on: vi.fn(),
    removeHandler: vi.fn(),
  },
  BrowserWindow: class {},
}))
vi.mock('../../src/main/ipc/broadcast', () => ({
  sendToRenderer: (_win: unknown, channel: string, payload: { requestId: string }) => {
    mocks.sent.push({ channel, payload })
  },
}))

import { registerAgentQuestionHandlers } from '../../src/main/ipc/agent-question-handlers'
import {
  requestAgentQuestion,
  resetAgentQuestionForTests,
} from '../../src/main/services/dsh/agent-question'

async function call(channel: string, ...args: unknown[]) {
  const fn = handlers.get(channel)
  if (!fn) throw new Error(`handler not registered: ${channel}`)
  return fn({} as never, ...args)
}

const QUESTION = { sessionId: 's1', questions: [{ id: 'q1', title: '哪一班?', options: [] }] }

beforeEach(() => {
  vi.clearAllMocks()
  handlers.clear()
  mocks.sent.length = 0
  mocks.win.isDestroyed.mockReturnValue(false)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  resetAgentQuestionForTests()
  registerAgentQuestionHandlers(mocks.win as never)
})
afterEach(() => {
  resetAgentQuestionForTests()
  vi.restoreAllMocks()
})

describe('agent-question-handlers IPC 边界', () => {
  it('运行时提问 → 推给界面并带 requestId;界面作答 → 归一后交还运行时', async () => {
    const pending = requestAgentQuestion(QUESTION) as Promise<AgentQuestionResult>
    expect(mocks.sent).toHaveLength(1)
    const { channel, payload } = mocks.sent[0]
    expect(channel).toBe(IPC.IPC_AGENT_QUESTION_REQUEST)
    expect(payload.requestId).toBeTruthy()

    expect(
      await call(IPC.IPC_AGENT_QUESTION_RESPOND, payload.requestId, {
        answers: [{ id: 'q1', selected: ['A'], custom: '三班' }],
      }),
    ).toEqual({ success: true })
    expect(await pending).toEqual({
      answers: [{ id: 'q1', selected: ['A'], custom: '三班' }],
    })
  })

  it('窗口已销毁:提问按取消收尾,不向模型抛错,也不往界面推', async () => {
    mocks.win.isDestroyed.mockReturnValue(true)
    expect(await requestAgentQuestion(QUESTION)).toEqual({ cancelled: true })
    expect(mocks.sent).toHaveLength(0)
  })

  it('respond: 缺 requestId → 失败信封,并说明原因(不是静默的 false)', async () => {
    for (const id of [undefined, '', 7]) {
      const r = (await call(IPC.IPC_AGENT_QUESTION_RESPOND, id, { cancelled: true })) as {
        success: boolean
        error?: string
      }
      expect(r.success, String(id)).toBe(false)
      expect(r.error, String(id)).toMatch(/requestId/)
    }
  })

  it('respond: 不认识的 requestId(已超时 / 已取消)→ success:false,不抛', async () => {
    expect(await call(IPC.IPC_AGENT_QUESTION_RESPOND, 'ghost', { cancelled: true })).toEqual({
      success: false,
    })
  })

  it('respond: 显式取消 → { cancelled: true };取消绝不等于同意', async () => {
    const pending = requestAgentQuestion(QUESTION) as Promise<AgentQuestionResult>
    await call(IPC.IPC_AGENT_QUESTION_RESPOND, mocks.sent[0].payload.requestId, {
      cancelled: true,
      answers: [{ id: 'q1', selected: ['同意'] }],
    })
    expect(await pending).toEqual({ cancelled: true })
  })

  it('respond: 形状不对(非对象 / answers 不是数组 / 项全没有效 id)→ 按取消处理,不编造答案', async () => {
    for (const bad of ['ok', null, { answers: 'q1' }, { answers: [{ id: 7 }, 'x', null] }, {}]) {
      const pending = requestAgentQuestion(QUESTION) as Promise<AgentQuestionResult>
      const requestId = mocks.sent[mocks.sent.length - 1].payload.requestId
      expect(await call(IPC.IPC_AGENT_QUESTION_RESPOND, requestId, bad)).toEqual({ success: true })
      expect(await pending, JSON.stringify(bad)).toEqual({ cancelled: true })
    }
  })

  it('respond: answers 归一 —— 只留字符串 id 与字符串选项,custom 非文本不带,空 id 的项丢弃', async () => {
    const pending = requestAgentQuestion(QUESTION) as Promise<AgentQuestionResult>
    await call(IPC.IPC_AGENT_QUESTION_RESPOND, mocks.sent[0].payload.requestId, {
      answers: [
        { id: 'q1', selected: ['A', 3, null], custom: 9 },
        { id: '', selected: ['B'] },
        { id: 'q2' },
      ],
    })
    expect(await pending).toEqual({
      answers: [
        { id: 'q1', selected: ['A'] },
        { id: 'q2', selected: [] },
      ],
    })
  })
})
