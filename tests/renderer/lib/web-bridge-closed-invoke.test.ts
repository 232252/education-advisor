// =============================================================
// batch 38 — web-bridge 断连后 invoke 不得永久挂起
// close 只 reject 存量 pending 并 clear;close 之后新 invoke 仍入
// pending,ws.send 静默丢弃且不会再有 close 事件 → promise 永不 settle。
// 契约: 连接已关闭后 invoke 立即 reject(连接已关闭),不入 pending 挂起。
// =============================================================

import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  setIpcRuntime: vi.fn(),
  setWebUiRuntime: vi.fn(),
  instances: [] as Array<FakeWS>,
}))

type Fn = (...args: unknown[]) => void

class FakeWS {
  url: string
  readyState = 1
  sent: string[] = []
  listeners = new Map<string, Fn[]>()
  constructor(url: string) {
    this.url = url
    mocks.instances.push(this)
  }
  addEventListener(ev: string, fn: Fn) {
    this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), fn])
  }
  send(data: string) {
    this.sent.push(data)
  }
  trigger(ev: string, arg: unknown) {
    for (const fn of this.listeners.get(ev) ?? []) fn(arg)
  }
}

vi.mock('@shared/ipc-runtime', () => ({ setIpcRuntime: mocks.setIpcRuntime }))
vi.mock('../../../src/renderer/lib/runtime-env', () => ({
  setWebUiRuntime: mocks.setWebUiRuntime,
  setWebUiCapabilities: vi.fn(),
  setHostGeneration: vi.fn(),
  getWebUiClientId: () => 'test-client-id',
}))

import { installWebBridge } from '../../../src/renderer/lib/web-bridge'

function lastRuntime(): {
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>
} {
  return mocks.setIpcRuntime.mock.calls.at(-1)?.[0] as never
}

describe('web-bridge — 断连后 invoke', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.instances.length = 0
    vi.stubGlobal('WebSocket', FakeWS)
    sessionStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  it('close 之后新 invoke 立即 reject(不永久挂起)', async () => {
    sessionStorage.setItem('ea-webui-k', 'T')
    const p = installWebBridge()
    const ws = mocks.instances[0]
    ws.trigger('open', undefined)
    await p
    const rt = lastRuntime()

    // 连接关闭
    ws.trigger('close', undefined)

    // close 之后的新 invoke 必须 reject,不得入 pending 永久挂起
    const r = rt.invoke('db:query-after-close')
    await expect(r).rejects.toThrow(/closed|关闭/i)
  })

  it('close 前在途 invoke 仍被拒绝(回归锚)', async () => {
    sessionStorage.setItem('ea-webui-k', 'T')
    const p = installWebBridge()
    const ws = mocks.instances[0]
    ws.trigger('open', undefined)
    await p
    const rt = lastRuntime()
    const r = rt.invoke('db:in-flight')
    ws.trigger('close', undefined)
    await expect(r).rejects.toThrow('WebUI connection closed')
  })

  it('连接正常时 invoke 正常应答(回归锚)', async () => {
    sessionStorage.setItem('ea-webui-k', 'T')
    const p = installWebBridge()
    const ws = mocks.instances[0]
    ws.trigger('open', undefined)
    await p
    const rt = lastRuntime()
    const r = rt.invoke('db:ok')
    ws.trigger('message', { data: JSON.stringify({ id: '1', type: 'result', data: { ok: 1 } }) })
    await expect(r).resolves.toEqual({ ok: 1 })
  })
})