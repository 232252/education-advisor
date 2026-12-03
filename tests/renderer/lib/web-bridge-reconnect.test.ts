// WebUI bridge 重连契约: 首次连接、指数退避、监听器保留、pending reject、
// 显式幂等重放、普通写入不重放,以及同源 WS 传输。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
  invoke: (
    channel: string,
    ...args: unknown[]
  ) => Promise<unknown>
  on: (channel: string, listener: (data: unknown) => void) => () => void
  send: (channel: string, ...args: unknown[]) => void
} {
  return mocks.setIpcRuntime.mock.calls.at(-1)?.[0] as never
}


describe('installWebBridge 重连', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    mocks.instances.length = 0
    vi.stubGlobal('WebSocket', FakeWS)
    sessionStorage.clear()
    sessionStorage.setItem('ea-webui-k', 'T')
    window.history.replaceState(null, '', '/')
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('首次连接失败仍只拒装,不偷偷重连', async () => {
    const p = installWebBridge()
    const ws = mocks.instances[0]
    ws.trigger('error', undefined)
    ws.trigger('close', undefined)
    await expect(p).resolves.toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.instances).toHaveLength(1)
    expect(mocks.setIpcRuntime).not.toHaveBeenCalled()
  })

  it('首次 8s 超时后仍按首次失败语义拒装', async () => {
    const p = installWebBridge()
    await vi.advanceTimersByTimeAsync(8000)
    await expect(p).resolves.toBe(false)
    mocks.instances[0].trigger('close', undefined)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.instances).toHaveLength(1)
  })

  it('断线后按 500ms、1s、2s 重连,open 后重置退避', async () => {
    const p = installWebBridge()
    mocks.instances[0].trigger('open', undefined)
    await expect(p).resolves.toBe(true)
    const initial = lastRuntime()

    mocks.instances[0].trigger('close', undefined)
    await vi.advanceTimersByTimeAsync(499)
    expect(mocks.instances).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.instances).toHaveLength(2)
    expect(mocks.instances[1].url).toBe(`ws://${window.location.host}/ws?k=T`)

    mocks.instances[1].trigger('close', undefined)
    await vi.advanceTimersByTimeAsync(999)
    expect(mocks.instances).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.instances).toHaveLength(3)
    mocks.instances[2].trigger('close', undefined)
    await vi.advanceTimersByTimeAsync(2000)
    expect(mocks.instances).toHaveLength(4)

    // 重连成功后重新建立 runtime,调用方重新解析到新 runtime。
    mocks.instances[3].trigger('open', undefined)
    expect(mocks.setIpcRuntime).toHaveBeenCalledTimes(2)
    const reconnected = lastRuntime()
    expect(reconnected).not.toBe(initial)
    const result = reconnected.invoke('db:after-reconnect')
    mocks.instances[3].trigger('message', {
      data: JSON.stringify({ id: '1', type: 'result', data: 'ok' }),
    })
    await expect(result).resolves.toBe('ok')

    mocks.instances[3].trigger('close', undefined)
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.instances).toHaveLength(5)
  })

  it('监听器跨重连保留,退订仍有效,事件无需逐条重发', async () => {
    const p = installWebBridge()
    const first = mocks.instances[0]
    first.trigger('open', undefined)
    await p
    const rt = lastRuntime()
    const got: unknown[] = []
    const off = rt.on('ch:persist', (data) => got.push(data))
    first.trigger('message', {
      data: JSON.stringify({ type: 'event', channel: 'ch:persist', data: 1 }),
    })
    first.trigger('close', undefined)
    await vi.advanceTimersByTimeAsync(500)
    const second = mocks.instances[1]
    second.trigger('open', undefined)
    expect(second.sent).toEqual([JSON.stringify({ type: 'subscribe', channel: 'ch:persist' })])
    second.trigger('message', {
      data: JSON.stringify({ type: 'event', channel: 'ch:persist', data: 2 }),
    })
    expect(got).toEqual([1, 2])
    off()
    second.trigger('message', {
      data: JSON.stringify({ type: 'event', channel: 'ch:persist', data: 3 }),
    })
    expect(got).toEqual([1, 2])
  })

  it('close 明确 reject 全部在途调用,重连窗口内新调用也立即 reject', async () => {
    const p = installWebBridge()
    const first = mocks.instances[0]
    first.trigger('open', undefined)
    await p
    const rt = lastRuntime()
    const normal = rt.invoke('db:normal')
    const idempotent = rt.invoke('db:idempotent', { idempotencyKey: 'once-1' }, 'x')
    first.trigger('close', undefined)
    await expect(normal).rejects.toThrow('WebUI connection closed')
    await expect(idempotent).rejects.toThrow('WebUI connection closed')
    await expect(rt.invoke('db:during-reconnect')).rejects.toThrow('WebUI connection closed')
    await expect(
      rt.invoke('db:idempotent-during-reconnect', { idempotencyKey: 'once-2' }, 'y'),
    ).rejects.toThrow('WebUI connection closed')
  })

  it('仅显式幂等调用按相同 id/key/args 在重连后重放一次', async () => {
    const p = installWebBridge()
    const first = mocks.instances[0]
    first.trigger('open', undefined)
    await p
    const rt = lastRuntime()
    const call = rt.invoke('db:save', { idempotencyKey: 'save-42' }, { value: 7 })
    const frame = JSON.parse(first.sent[0])
    expect(frame).toMatchObject({
      id: '1',
      type: 'invoke',
      channel: 'db:save',
      args: [{ value: 7 }],
      idempotencyKey: 'save-42',
    })
    expect(frame.clientId).toEqual(expect.any(String))
    first.trigger('close', undefined)
    await expect(call).rejects.toThrow('WebUI connection closed')

    await vi.advanceTimersByTimeAsync(500)
    const second = mocks.instances[1]
    second.trigger('open', undefined)
    expect(second.sent.map((raw) => JSON.parse(raw))).toEqual([frame])
    second.trigger('message', {
      data: JSON.stringify({ id: frame.id, type: 'result', data: 'saved' }),
    })
    // 重放响应不挂起、不导致额外重发。
    expect(second.sent).toHaveLength(1)
    second.trigger('close', undefined)
    await vi.advanceTimersByTimeAsync(500)
    const third = mocks.instances[2]
    third.trigger('open', undefined)
    expect(third.sent).toEqual([])
  })

  it('隐私通道即使显式带 idempotencyKey 也不跨重连重放', async () => {
    const p = installWebBridge()
    const first = mocks.instances[0]
    first.trigger('open', undefined)
    await p
    const rt = lastRuntime()
    const call = rt.invoke('privacy:load', { idempotencyKey: 'privacy-once' }, 'password')
    first.trigger('close', undefined)
    await expect(call).rejects.toThrow('WebUI connection closed')

    await vi.advanceTimersByTimeAsync(500)
    const second = mocks.instances[1]
    second.trigger('open', undefined)
    expect(second.sent).toEqual([])
  })

  it('普通写 invoke 与 send 在断线后绝不重放', async () => {
    const p = installWebBridge()
    const first = mocks.instances[0]
    first.trigger('open', undefined)
    await p
    const rt = lastRuntime()
    const normal = rt.invoke('db:write', 1)
    const businessPayload = rt.invoke('db:write-business-options', { idempotencyKey: 'business-payload' }, 1)
    // 业务 payload 若恰好带同名首参,按显式 options 契约处理;普通第二参不会被误判。
    rt.send('ui:toast', 'before-close')
    expect(JSON.parse(first.sent[0])).toMatchObject({
      id: '1',
      type: 'invoke',
      channel: 'db:write',
      args: [1],
    })
    expect(JSON.parse(first.sent[1])).toMatchObject({
      id: '2',
      type: 'invoke',
      channel: 'db:write-business-options',
      args: [1],
      idempotencyKey: 'business-payload',
    })
    first.trigger('close', undefined)
    await expect(normal).rejects.toThrow('WebUI connection closed')
    await expect(businessPayload).rejects.toThrow('WebUI connection closed')
    rt.send('ui:toast', 'during-close')

    await vi.advanceTimersByTimeAsync(500)
    const second = mocks.instances[1]
    second.trigger('open', undefined)
    expect(second.sent.map((raw) => JSON.parse(raw))).toEqual([
      expect.objectContaining({ id: '2', type: 'invoke', channel: 'db:write-business-options', args: [1], idempotencyKey: 'business-payload' }),
    ])
    const after = rt.invoke('db:write-after-reconnect', 2)
    expect(JSON.parse(second.sent[1])).toMatchObject({
      id: '3',
      type: 'invoke',
      channel: 'db:write-after-reconnect',
      args: [2],
    })
    second.trigger('message', {
      data: JSON.stringify({ id: '3', type: 'result', data: 'ok' }),
    })
    await expect(after).resolves.toBe('ok')
  })
})
