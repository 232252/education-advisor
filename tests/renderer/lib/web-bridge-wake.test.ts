// WebUI bridge — 手机上的连接体验 (ADR 0015 的远程连接部分)
// 覆盖: 断线 / 恢复经 ea:host-connection 通报给界面;
//       回到前台或网络恢复时不等退避计时, 立刻重连; 没网时不插队;
//       回到前台时敲一下看起来还开着的连接 (ping), 没回音就关掉它走重连。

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
  closed = false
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
  close() {
    this.closed = true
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

import { announceHostConnection } from '../../../src/renderer/lib/host-connection'
import { installWebBridge } from '../../../src/renderer/lib/web-bridge'

const states: string[] = []
const onState = (e: Event): void => {
  states.push((e as CustomEvent<{ state: string }>).detail.state)
}

/** 装好桥并连上一次, 返回那一条连接 */
async function connectOnce(): Promise<FakeWS> {
  const p = installWebBridge()
  const ws = mocks.instances.at(-1) as FakeWS
  ws.trigger('open', undefined)
  await expect(p).resolves.toBe(true)
  return ws
}

function backToForeground(visible: boolean): void {
  const spy = vi
    .spyOn(document, 'visibilityState', 'get')
    .mockReturnValue(visible ? 'visible' : 'hidden')
  try {
    document.dispatchEvent(new Event('visibilitychange'))
  } finally {
    spy.mockRestore()
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mocks.instances.length = 0
  states.length = 0
  vi.stubGlobal('WebSocket', FakeWS)
  sessionStorage.clear()
  sessionStorage.setItem('ea-webui-k', 'T')
  window.history.replaceState(null, '', '/')
  window.addEventListener('ea:host-connection', onState)
})

afterEach(() => {
  window.removeEventListener('ea:host-connection', onState)
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('连接状态通报', () => {
  it('首次连接失败不算「断线」, 不通报; 连上通报 online, 断了通报 reconnecting, 连回来再通报 online', async () => {
    const failed = installWebBridge()
    mocks.instances[0].trigger('error', undefined)
    await expect(failed).resolves.toBe(false)
    expect(states).toEqual([])

    const ws = await connectOnce()
    expect(states).toEqual(['online'])
    ws.trigger('close', undefined)
    expect(states).toEqual(['online', 'reconnecting'])
    await vi.advanceTimersByTimeAsync(500)
    mocks.instances.at(-1)?.trigger('open', undefined)
    expect(states).toEqual(['online', 'reconnecting', 'online'])
  })

  it('事件带 state, HostConnectionBanner 据此显示', () => {
    announceHostConnection('reconnecting')
    expect(states).toEqual(['reconnecting'])
  })
})

describe('回到前台 / 网络恢复: 不等退避计时', () => {
  /** 断线后让每一次重连都失败, 退避涨到上限 (30 秒); 返回最后那条连接 */
  async function dropToMaxBackoff(ws: FakeWS, attempts: number): Promise<void> {
    ws.trigger('close', undefined)
    for (let i = 0; i < attempts; i++) {
      // 每轮只走一步: 当前挂着的计时 (最长 30 秒) 到点, 开一条新连接
      await vi.advanceTimersByTimeAsync(30_000)
      mocks.instances.at(-1)?.trigger('close', undefined)
    }
  }

  it('正在等 30 秒退避时回到前台 → 马上重连, 原来的计时作废', async () => {
    const ws = await connectOnce()
    await dropToMaxBackoff(ws, 7)
    const before = mocks.instances.length
    await vi.advanceTimersByTimeAsync(29_000)
    expect(mocks.instances).toHaveLength(before)
    backToForeground(true)
    expect(mocks.instances).toHaveLength(before + 1)
    await vi.advanceTimersByTimeAsync(31_000)
    expect(mocks.instances).toHaveLength(before + 1)
  })

  it('切到后台不触发; 没在等计时 (连着) 时回前台也不新开连接', async () => {
    const ws = await connectOnce()
    backToForeground(false)
    expect(mocks.instances).toHaveLength(1)
    backToForeground(true)
    expect(mocks.instances).toHaveLength(1)
    // 只是敲了一下连接
    expect(ws.sent).toEqual([expect.stringContaining('"type":"ping"')])
  })

  it('网络恢复 (online 事件) 同样立刻重连', async () => {
    const ws = await connectOnce()
    await dropToMaxBackoff(ws, 1)
    const before = mocks.instances.length
    await vi.advanceTimersByTimeAsync(100)
    window.dispatchEvent(new Event('online'))
    expect(mocks.instances).toHaveLength(before + 1)
  })

  it('没网的时候不插队: 计时照常走, 免得取消之后没人再连', async () => {
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const ws = await connectOnce()
    await dropToMaxBackoff(ws, 1)
    const before = mocks.instances.length
    await vi.advanceTimersByTimeAsync(100)
    backToForeground(true)
    window.dispatchEvent(new Event('online'))
    expect(mocks.instances).toHaveLength(before)
    // 这一步退避是 1 秒, 已经走了 100ms
    await vi.advanceTimersByTimeAsync(901)
    expect(mocks.instances).toHaveLength(before + 1)
    onLine.mockRestore()
  })
})

describe('回到前台时敲一下连接', () => {
  it('电脑端有回音 → 连接保留', async () => {
    const ws = await connectOnce()
    backToForeground(true)
    expect(ws.sent.at(-1)).toContain('"type":"ping"')
    ws.trigger('message', { data: JSON.stringify({ type: 'pong', at: 1 }) })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ws.closed).toBe(false)
    expect(mocks.instances).toHaveLength(1)
  })

  it('8 秒里一点消息都没有 → 关掉这条连接, 走重连', async () => {
    const ws = await connectOnce()
    backToForeground(true)
    await vi.advanceTimersByTimeAsync(7_999)
    expect(ws.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(ws.closed).toBe(true)
    // 真实浏览器里 close() 之后派发 close 事件 → 通报断线并重连
    ws.trigger('close', undefined)
    expect(states).toEqual(['online', 'reconnecting'])
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.instances).toHaveLength(2)
  })

  it('连接本来就不开着 (正在重连) 时不发 ping', async () => {
    const ws = await connectOnce()
    ws.trigger('close', undefined)
    backToForeground(true)
    expect(ws.sent).toEqual([])
  })
})
