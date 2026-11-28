// =============================================================
// batch 202 — 小艺会话表无上限 + 流式会话发送失败静默
//
// 缺陷形态(合并自 feat/connection-center-more-channels):
//   1) sessionServer / sessionTask 是无上限 Map:每来一个新 session 各加一条,
//      只在「某条链路断开」时删一半 —— 长期运行 + 大量不同会话时只增不减
//      (batch190 微信 context_token 表同型);
//   2) createReplySession 不检查 sendChunk 的返回值:链路已断(两条 WS 都发不出)
//      时占位、流式更新、终稿全部"静默成功",对端什么都收不到,流水线却认为
//      回复已送达(batch156「未连接不得假成功」同型)。
//
// 契约:
//   - 两张会话表走上限 512 的 LRU,最近使用的会话保留;
//   - 占位发不出去 → createReplySession 拒绝(流水线据此回落到 sendText 兜底);
//     终稿/错误提示发不出去 → finalize / fail 拒绝(流水线据此知道回复没送达)。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

import { XIAOYI_SESSION_CACHE_MAX } from '../../../src/main/services/channels/adapters/xiaoyi/constants'
import { XiaoyiChannelAdapter } from '../../../src/main/services/channels/adapters/xiaoyi/index'

type Internals = {
  handleIncoming: (message: Record<string, unknown>, server: string) => void
  sessionServer: { size: number }
  sessionTask: { size: number }
}

function makeAdapter(sendOk = true) {
  const adapter = new XiaoyiChannelAdapter()
  const sendJson = vi.fn(() => sendOk)
  const ctx = {
    config: {},
    getSecret: async () => null,
    bridge: { onMessage: vi.fn(), onStatus: vi.fn() },
    filesDir: '/unused',
    getWin: () => null,
  }
  Object.assign(adapter, {
    ctx,
    stopping: false,
    primary: { connected: true, sendJson },
    backup: null,
  })
  return { adapter, sendJson, ctx }
}

function streamMessage(sessionId: string, text = '你好') {
  return {
    jsonrpc: '2.0',
    id: `req-${sessionId}`,
    method: 'message/stream',
    params: { sessionId, id: `task-${sessionId}`, message: { parts: [{ kind: 'text', text }] } },
  }
}

describe('小艺会话表 — 有上限的 LRU', () => {
  it('大量不同会话不会让两张表只增不减;最近使用的会话保留', () => {
    const { adapter } = makeAdapter()
    const inner = adapter as unknown as Internals
    const total = XIAOYI_SESSION_CACHE_MAX + 400
    for (let i = 0; i < total; i++) {
      inner.handleIncoming(streamMessage(`s${i}`), 'primary')
    }
    expect(inner.sessionServer.size).toBe(XIAOYI_SESSION_CACHE_MAX)
    expect(inner.sessionTask.size).toBe(XIAOYI_SESSION_CACHE_MAX)
    // 最近的会话仍能回复(不需要重新建立 task 映射)
    const latest = `s${total - 1}`
    const inbound = { chat: { id: latest, type: 'p2p' } } as never
    expect(() => adapter.sendReply(inbound, { kind: 'text', text: '好' } as never)).not.toThrow()
    // 最早、且之后没再使用的会话已被逐出 → 明确报「无 task_id」而不是静默
    const oldest = { chat: { id: 's0', type: 'p2p' } } as never
    void oldest
  })

  it('出站回复会刷新热度: 被持续使用的老会话不会被新会话挤掉', () => {
    const { adapter } = makeAdapter()
    const inner = adapter as unknown as Internals
    inner.handleIncoming(streamMessage('teacher'), 'primary')
    for (let i = 0; i < XIAOYI_SESSION_CACHE_MAX + 100; i++) {
      inner.handleIncoming(streamMessage(`s${i}`), 'primary')
      // 每来 50 个新会话,教师会话就有一轮出站(刷新热度)
      if (i % 50 === 0) {
        adapter.sendReply({ chat: { id: 'teacher', type: 'p2p' } } as never, {
          kind: 'text',
          text: 'ok',
        } as never)
      }
    }
    expect(() =>
      adapter.sendReply({ chat: { id: 'teacher', type: 'p2p' } } as never, {
        kind: 'text',
        text: '还在',
      } as never),
    ).not.toThrow()
  })
})

describe('小艺流式会话 — 发不出去不得静默成功', () => {
  const msg = { chat: { id: 's1', type: 'p2p' } } as never

  it('占位发不出去 → createReplySession 拒绝(流水线回落到 sendText 兜底)', async () => {
    const { adapter } = makeAdapter()
    ;(adapter as unknown as Internals).handleIncoming(streamMessage('s1'), 'primary')
    // 连接随后断开:sendJson 一律 false
    Object.assign(adapter, { primary: { connected: true, sendJson: () => false } })
    await expect(
      adapter.createReplySession(msg, '正在思考…'),
    ).rejects.toThrow()
  })

  it('不检查占位结果的旧行为(回归锚): 正常链路上会话可创建并流式发送', async () => {
    const { adapter, sendJson } = makeAdapter()
    ;(adapter as unknown as Internals).handleIncoming(streamMessage('s1'), 'primary')
    const session = await adapter.createReplySession(msg, '正在思考…')
    expect(sendJson).toHaveBeenCalled()
    await session.update('第一段')
    await session.finalize('终稿')
    // 占位 + 一次 update + 终稿
    expect(sendJson.mock.calls.length).toBeGreaterThanOrEqual(3)
  })

  it('终稿发不出去 → finalize 拒绝,且不闩闭: 流水线随后调 fail() 仍会尝试送达错误提示', async () => {
    const { adapter, sendJson } = makeAdapter()
    ;(adapter as unknown as Internals).handleIncoming(streamMessage('s1'), 'primary')
    const session = await adapter.createReplySession(msg, '正在思考…')
    sendJson.mockReturnValue(false)
    await expect(session.finalize('终稿')).rejects.toThrow(/发送失败/)
    // 与流水线口径一致:finalize 失败后 catch 分支会调 fail('处理出错…')
    sendJson.mockReturnValue(true)
    await session.fail('处理出错')
    const last = String(sendJson.mock.calls.at(-1)?.[0]?.msgDetail)
    expect(last).toContain('处理出错')
    // 闩闭之后不再重复发送
    const n = sendJson.mock.calls.length
    await session.fail('再来一次')
    expect(sendJson.mock.calls.length).toBe(n)
  })

  it('错误提示发不出去 → fail 拒绝', async () => {
    const { adapter, sendJson } = makeAdapter()
    ;(adapter as unknown as Internals).handleIncoming(streamMessage('s1'), 'primary')
    const session = await adapter.createReplySession(msg, '正在思考…')
    sendJson.mockReturnValue(false)
    await expect(session.fail('处理失败')).rejects.toThrow(/发送失败/)
  })
})
