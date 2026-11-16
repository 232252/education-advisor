// =============================================================
// batch 80 — Telegram 重连后旧轮询循环存活致重复入站
// 共享 stopRequested:disconnect 置 true 后 connect 重置 false,旧循环
// (在途 getUpdates 中)永不退出,两循环共享 offset 各自 onMessage →
// 每条消息投递两次(双倍 agent 运行/回复)。旧 disconnect 还无条件抹新
// loopPromise。与 matrix batch57 已修缺陷同类。
// 契约: 重连后旧循环不再投递,只有新循环入站;disconnect 按句柄身份收尾。
// =============================================================

import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const mocks = vi.hoisted(() => ({
  jsonFetch: vi.fn(),
}))

vi.mock('../../../src/main/services/channels/adapters/_shared/bot-http', () => ({
  jsonFetch: mocks.jsonFetch,
  outboundText: (c: { text: string }) => c.text,
  proxyHint: () => '',
}))

import { createTelegramAdapter } from '../../../src/main/services/channels/adapters/telegram/index'

function updatesResponse(updateId: number, text: string) {
  return {
    ok: true,
    status: 200,
    json: {
      ok: true,
      result: [
        {
          update_id: updateId,
          message: {
            message_id: updateId,
            text,
            chat: { id: 1, type: 'private' },
            from: { id: 2, first_name: '家长' },
          },
        },
      ],
    },
    text: '',
  }
}

function makeCtx() {
  const onMessage = vi.fn()
  const onStatus = vi.fn()
  return {
    ctx: {
      config: {},
      getSecret: vi.fn(async () => 'bot-token'),
      bridge: { onMessage, onStatus },
    } as never,
    onMessage,
    onStatus,
  }
}

async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

describe('Telegram — 重连旧循环守卫', () => {
  it('disconnect→reconnect 后旧循环不再投递(无重复入站)', async () => {
    const pending: Array<(v: unknown) => void> = []
    mocks.jsonFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('getMe')) {
        return { ok: true, status: 200, json: { ok: true }, text: '' }
      }
      return new Promise((r) => {
        pending.push(r)
      })
    })

    const adapter = createTelegramAdapter()
    const { ctx, onMessage } = makeCtx()
    await adapter.connect(ctx)
    await flush()
    // 旧循环挂在第一次 getUpdates(在途)
    expect(pending.length).toBe(1)

    // disconnect 不 await(旧循环仍在途),立即 reconnect
    void adapter.disconnect()
    const { ctx: ctx2, onMessage: onMessage2 } = makeCtx()
    await adapter.connect(ctx2)
    await flush()
    // 新循环挂在第二次 getUpdates
    expect(pending.length).toBe(2)

    // 旧循环在途 getUpdates 此刻才返回 —— 不得投递(代数已失配)
    pending[0](updatesResponse(100, '旧循环的问题'))
    await flush()
    expect(onMessage).not.toHaveBeenCalled()

    // 新循环 getUpdates 返回 —— 正常入站一次
    pending[1](updatesResponse(200, '新循环的问题'))
    await flush()
    expect(onMessage2).toHaveBeenCalledTimes(1)
    expect(onMessage).not.toHaveBeenCalled()

    // 停止:释放新循环挂起的下一轮 getUpdates,disconnect 须真正等待新循环
    const stopped = adapter.disconnect()
    await flush()
    pending[pending.length - 1](updatesResponse(300, '收尾'))
    await stopped
  })

  it('正常单连接入站一次(回归锚)', async () => {
    const pending: Array<(v: unknown) => void> = []
    mocks.jsonFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('getMe')) {
        return { ok: true, status: 200, json: { ok: true }, text: '' }
      }
      return new Promise((r) => {
        pending.push(r)
      })
    })
    const adapter = createTelegramAdapter()
    const { ctx, onMessage } = makeCtx()
    await adapter.connect(ctx)
    await flush()
    pending[0](updatesResponse(1, '你好'))
    await flush()
    expect(onMessage).toHaveBeenCalledTimes(1)
    const stopped = adapter.disconnect()
    await flush()
    pending[pending.length - 1](updatesResponse(2, '再见'))
    await stopped
  })
})