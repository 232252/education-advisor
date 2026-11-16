// batch 57 — Matrix 重连后旧同步循环存活致重复入站
// 共享 stopRequested 标志:disconnect 置 true 后 reconnect 重置 false,
// 旧循环(在重试 sleep 或在途 sync 中)永不退出,两循环共享 since
// 各自 onMessage → 每条消息投递两次(双倍 agent 运行/回复)。
// 契约: 重连后旧循环不再投递,只有新循环入站。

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

import { createMatrixAdapter } from '../../../src/main/services/channels/adapters/matrix/index'

function syncResponse(eventId: string) {
  return {
    ok: true,
    status: 200,
    json: {
      next_batch: 'batch1',
      rooms: {
        join: {
          room1: {
            timeline: {
              events: [
                {
                  type: 'm.room.message',
                  event_id: eventId,
                  sender: '@teacher:hs',
                  content: { msgtype: 'm.text', body: '老师的问题' },
                },
              ],
            },
          },
        },
      },
    },
    text: '',
  }
}

function makeCtx() {
  const onMessage = vi.fn()
  const onStatus = vi.fn()
  return {
    ctx: {
      config: { homeserver: 'https://hs.test', userId: '@bot:hs' },
      getSecret: vi.fn(async () => 'token'),
      bridge: { onMessage, onStatus },
    } as never,
    onMessage,
    onStatus,
  }
}

async function flush(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

describe('Matrix — 重连旧循环守卫', () => {
  it('disconnect→reconnect 后旧循环不再投递(无重复入站)', async () => {
    // 每次 sync 都返回受控 pending(避免紧密轮询 OOM),按调用序挂起
    const pendingSyncs: Array<(v: unknown) => void> = []
    mocks.jsonFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('whoami')) return { ok: true, status: 200, json: {}, text: '' }
      return new Promise((r) => {
        pendingSyncs.push(r)
      })
    })

    const adapter = createMatrixAdapter()
    const { ctx, onMessage } = makeCtx()
    await adapter.connect(ctx)
    await flush()
    // 旧循环挂在第一次 sync(在途)
    expect(pendingSyncs.length).toBe(1)

    // disconnect 不 await(旧循环仍在途),立即 reconnect
    void adapter.disconnect()
    const { ctx: ctx2, onMessage: onMessage2 } = makeCtx()
    await adapter.connect(ctx2)
    await flush()
    // 新循环挂在第二次 sync
    expect(pendingSyncs.length).toBe(2)

    // 旧循环的在途 sync 此刻才返回 —— 不得投递(代数已失配)
    pendingSyncs[0](syncResponse('evt-old'))
    await flush()
    expect(onMessage).not.toHaveBeenCalled()

    // 新循环的 sync 返回 —— 正常入站一次
    pendingSyncs[1](syncResponse('evt-new'))
    await flush()
    expect(onMessage2).toHaveBeenCalledTimes(1)
    expect(onMessage).not.toHaveBeenCalled()
    // 停止:新循环已挂在下一轮 sync 上,释放它让循环观察停止信号后退出
    // (disconnect 必须真正等待新循环 — 旧缺陷下句柄被抹掉会"立即完成"假绿)
    const stopped = adapter.disconnect()
    await flush()
    pendingSyncs[pendingSyncs.length - 1](syncResponse('evt-final'))
    await stopped
  })

  it('重连后旧 disconnect 收尾不清新循环句柄(再次 disconnect 仍等待新循环退出)', async () => {
    const pendingSyncs: Array<(v: unknown) => void> = []
    mocks.jsonFetch.mockImplementation(async (url: string) => {
      if (String(url).includes('whoami')) return { ok: true, status: 200, json: {}, text: '' }
      return new Promise((r) => {
        pendingSyncs.push(r)
      })
    })

    const adapter = createMatrixAdapter()
    const { ctx } = makeCtx()
    await adapter.connect(ctx)
    await flush()
    expect(pendingSyncs.length).toBe(1)

    // 旧 disconnect 挂在旧循环上(在途 sync 未返回),不 await 立即重连
    void adapter.disconnect()
    const { ctx: ctx2, onMessage: onMessage2 } = makeCtx()
    await adapter.connect(ctx2)
    await flush()
    expect(pendingSyncs.length).toBe(2)

    // 旧 sync 返回 → 旧循环退出 → 旧 disconnect 收尾执行。
    // 缺陷形态: 收尾无条件 this.loopPromise=null 把新循环句柄抹掉。
    pendingSyncs[0](syncResponse('evt-old'))
    await flush()

    // 再次 disconnect 必须等待新循环退出(新 sync 仍在途,不得立即完成)
    let secondDone = false
    const second = adapter.disconnect().then(() => {
      secondDone = true
    })
    await flush()
    expect(secondDone).toBe(false)

    // 新 sync 返回(此时 stopRequested=true) → 新循环退出 → disconnect 完成
    pendingSyncs[1](syncResponse('evt-new'))
    await second
    expect(secondDone).toBe(true)
    expect(onMessage2).not.toHaveBeenCalled()
  })
})