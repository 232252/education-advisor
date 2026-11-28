// =============================================================
// batch 201 — Telegram 长轮询异常退避:睡眠不可打断 + 退避状态跨连接残留
//
// 缺陷形态(合并自 feat/connection-center-more-channels):长轮询异常改为按共享
// 退避表重试(1s→2s→5s→10s→30s,封顶后每 60s),但睡眠是裸 setTimeout:
//   1) disconnect() 要 `await` 轮询循环,而循环正睡在最长 60s 的退避里 ——
//      教师点「断开」要等它睡完才落定(ChannelManager.stop 也在等);
//   2) 退避计数从不在重新连接时复位:断开重连后第一次异常就从上次的档位继续。
//
// 契约:
//   - 连续异常按退避表延迟重试;成功一次后复位;
//   - disconnect() 立即打断退避睡眠并落定(不依赖定时器推进);
//   - 重新连接后退避从头开始。
//
// 测试口径:getUpdates 的行为按脚本队列给出('fail' 抛错 / 'ok' 空成功 /
// 'park' 挂起代表一次在途的长轮询)。成功的空结果会立即发起下一轮,所以脚本
// 末尾必须 park —— 否则假 fetch 立即应答会让循环在微任务里空转。
// =============================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../src/main/utils/logger', () => ({
  log: vi.fn(),
  initLogger: vi.fn(),
  getLogFile: vi.fn(() => ''),
}))

const mocks = vi.hoisted(() => ({ jsonFetch: vi.fn() }))

vi.mock('../../../src/main/services/channels/adapters/_shared/bot-http', () => ({
  jsonFetch: mocks.jsonFetch,
  outboundText: (c: { text: string }) => c.text,
  proxyHint: () => '',
}))

import { createTelegramAdapter } from '../../../src/main/services/channels/adapters/telegram/index'

type Behavior = 'fail' | 'ok' | 'park'
const FAIL = { ok: false, status: 500, json: null, text: 'server boom' }
const OK_EMPTY = { ok: true, status: 200, json: { ok: true, result: [] }, text: '' }

/** getUpdates 行为脚本;耗尽后一律 park(等价于一次在途长轮询) */
let script: Behavior[] = []
/** 被挂起的长轮询的 resolver,可由测试手动应答 */
let parked: Array<(v: unknown) => void> = []

function updatesCalls(): number {
  return mocks.jsonFetch.mock.calls.filter((c: unknown[]) => String(c[0]).includes('getUpdates'))
    .length
}

function installFetch(): void {
  mocks.jsonFetch.mockImplementation(async (url: string) => {
    if (String(url).includes('getMe')) {
      return { ok: true, status: 200, json: { ok: true }, text: '' }
    }
    const behavior = script.shift() ?? 'park'
    if (behavior === 'fail') return FAIL
    if (behavior === 'ok') return OK_EMPTY
    return new Promise((resolve) => parked.push(resolve))
  })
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

/** 只冲刷微任务,不推进定时器 */
async function flushMicrotasks(rounds = 40): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve()
}

describe('Telegram — 长轮询异常退避', () => {
  let adapter: ReturnType<typeof createTelegramAdapter>
  beforeEach(() => {
    vi.useFakeTimers()
    mocks.jsonFetch.mockReset()
    script = []
    parked = []
    installFetch()
    adapter = createTelegramAdapter()
  })
  afterEach(async () => {
    // 先应答仍被挂起的长轮询(真实 long-poll 有 35s 超时,假 fetch 没有),否则
    // disconnect() 会一直等这次在途请求。
    for (const resolve of parked.splice(0)) resolve(FAIL)
    await flushMicrotasks()
    vi.clearAllTimers()
    await adapter.disconnect().catch(() => undefined)
    vi.useRealTimers()
  })

  it('连续异常按退避表延迟重试(1s → 2s → 5s)', async () => {
    script = ['fail', 'fail', 'fail', 'fail', 'park']
    await adapter.connect(makeCtx().ctx)
    await flushMicrotasks()
    expect(updatesCalls()).toBe(1)
    await vi.advanceTimersByTimeAsync(999)
    expect(updatesCalls(), '1s 之前不重试').toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(updatesCalls()).toBe(2)
    await vi.advanceTimersByTimeAsync(1999)
    expect(updatesCalls(), '第二次异常后等 2s').toBe(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(updatesCalls()).toBe(3)
    await vi.advanceTimersByTimeAsync(4999)
    expect(updatesCalls(), '第三次异常后等 5s').toBe(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(updatesCalls()).toBe(4)
  })

  it('退避睡眠期间 disconnect() 立即落定(不必睡完最长 60s)', async () => {
    // 1 + 2 + 5 + 10 = 18s 后的第 5 次异常睡 30s
    script = ['fail', 'fail', 'fail', 'fail', 'fail', 'park']
    await adapter.connect(makeCtx().ctx)
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(18_000)
    expect(updatesCalls()).toBe(5)
    let resolved = false
    const done = adapter.disconnect().then(() => {
      resolved = true
    })
    await flushMicrotasks()
    expect(resolved, '断开不应等待退避睡眠').toBe(true)
    await done
    expect(adapter.getStatus().status).toBe('disabled')
    // 睡眠已被打断:之后即使时间推进也不再发起请求
    await vi.advanceTimersByTimeAsync(120_000)
    expect(updatesCalls()).toBe(5)
  })

  it('重新连接后退避从头开始', async () => {
    script = ['fail', 'fail', 'fail', 'fail', 'fail', 'park']
    await adapter.connect(makeCtx().ctx)
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(18_000)
    expect(updatesCalls()).toBe(5)
    await adapter.disconnect()
    expect(adapter.getStatus().status).toBe('disabled')

    script = ['fail', 'park']
    await adapter.connect(makeCtx().ctx)
    await flushMicrotasks()
    const before = updatesCalls()
    expect(before).toBe(6)
    // 新连接的第一次异常应等 1s(而不是接着上次的 30s 档)
    await vi.advanceTimersByTimeAsync(999)
    expect(updatesCalls()).toBe(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(updatesCalls()).toBe(before + 1)
  })

  it('成功一次后退避复位', async () => {
    script = ['fail', 'fail', 'ok', 'park']
    await adapter.connect(makeCtx().ctx)
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(1000) // 第 2 次(异常后 1s)
    await vi.advanceTimersByTimeAsync(2000) // 第 3 次(异常后 2s)→ 成功
    await flushMicrotasks()
    expect(updatesCalls(), '成功后立即发起下一轮长轮询').toBe(4)
    expect(parked).toHaveLength(1)
    // 在途长轮询返回异常 → 应回到 1s 档(成功已把退避复位)
    parked[0]?.(FAIL)
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(999)
    expect(updatesCalls()).toBe(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(updatesCalls()).toBe(5)
  })
})
