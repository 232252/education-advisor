// =============================================================
// batch 178 — DshRuntime.dispose 与"正在握手的子进程"竞态 → 进程泄漏
//
// 缺陷:start() 里的 initialize 是异步握手,this.client 要等握手成功才赋值。
// 如果在这段窗口里调用 dispose()(用户在设置页切模型路由、退出应用、清空连接),
// dispose 看到 client 还是 null 就直接返回 —— 握手随后成功并把 this.client
// 赋给一个"已关闭"的运行时,子进程从此没人 close:残留的 dsh 进程仍持有 MCP
// 工具端点与注入的 API Key 环境;反复切模型会累积一串孤儿进程。
//
// 契约:
//   1) dispose 期间完成初始化的子进程必须立即 close,且不生效为可用 client;
//   2) dispose 后该运行时不可再用(明确拒绝),调用方应重建实例;
//   3) 从未启动过时 dispose 不误关任何东西,且幂等。
// =============================================================

import { describe, expect, it } from 'vitest'
import type { DshClientLike, DshSubscriptionLike } from '../runtime'
import { DshRuntime } from '../runtime'

type RuntimeInternals = {
  start(): Promise<DshClientLike>
}

/** 可 gated 的假客户端:initialize 挂起直到手动放行,close 计数 */
function makeGatedClient() {
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  const state = { initCalls: 0, closeCalls: 0 }
  const client: DshClientLike = {
    async initialize() {
      state.initCalls += 1
      await gate
      return { serverInfo: { name: 'fake', version: '0' } }
    },
    async prompt() {
      return { ok: true }
    },
    subscribe(): DshSubscriptionLike {
      return { next: () => new Promise(() => {}), close: () => {} }
    },
    async close() {
      state.closeCalls += 1
    },
  }
  return { client, state, release }
}

function createRuntime(client: DshClientLike) {
  return new DshRuntime({
    provider: 'x',
    model: 'm',
    createClient: async () => client,
  })
}

const startOf = (runtime: DshRuntime) => (runtime as unknown as RuntimeInternals).start()

describe('DshRuntime — dispose 与握手竞态(进程泄漏)', () => {
  it('握手期间 dispose:子进程起来后立即被 close,且不会被当作可用 client', async () => {
    const { client, state, release } = makeGatedClient()
    const runtime = createRuntime(client)

    const starting = startOf(runtime)
    const settled = starting.then(
      () => 'resolved',
      (e: unknown) => `rejected:${e instanceof Error ? e.message : String(e)}`,
    )

    const disposing = runtime.dispose()
    release()
    const [outcome] = await Promise.all([settled, disposing])

    expect(state.initCalls).toBe(1)
    // 关键:握手成功后的子进程必须被关掉(修复前 closeCalls === 0 → 进程泄漏)
    expect(state.closeCalls).toBe(1)
    expect(outcome).toMatch(/^rejected:/)
  })

  it('dispose 后运行时不可再用:再次 start 明确拒绝,不会又拉一个进程', async () => {
    const { client, state, release } = makeGatedClient()
    const runtime = createRuntime(client)
    const disposing = runtime.dispose()
    release()
    await disposing

    await expect(startOf(runtime)).rejects.toThrow('已关闭')
    expect(state.initCalls).toBe(0)
  })

  it('从未启动过时 dispose 不误关任何东西,且幂等(回归锚)', async () => {
    const { client, state } = makeGatedClient()
    const runtime = createRuntime(client)
    await expect(runtime.dispose()).resolves.toBeUndefined()
    await expect(runtime.dispose()).resolves.toBeUndefined()
    expect(state.initCalls).toBe(0)
    expect(state.closeCalls).toBe(0)
  })
})
