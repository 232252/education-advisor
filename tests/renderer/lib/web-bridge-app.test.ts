// @vitest-environment node
// loopback 同源入口在 node + 最小 window 下锁定 URL 契约。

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

const storage = new Map<string, string>()
const replaceState = vi.fn()
let location = new URL('http://127.0.0.1:43210/index')

/** 连通过之后桥会向界面通报连接状态 (window 事件), 并装「回到前台立刻重连」的监听: 最小 window 得有这几样 */
function minimalWindow() {
  return {
    location,
    history: { replaceState },
    setTimeout,
    clearTimeout,
    dispatchEvent: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }
}

describe('installWebBridge loopback same-origin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.instances.length = 0
    storage.clear()
    location = new URL('http://127.0.0.1:43210/index')
    vi.stubGlobal('WebSocket', FakeWS)
    vi.stubGlobal('sessionStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    vi.stubGlobal('window', minimalWindow())
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('无 token 的 loopback 同源页面凭 Cookie 连接 ws://127.0.0.1:43210/ws', async () => {
    const p = installWebBridge()
    expect(mocks.instances[0].url).toBe('ws://127.0.0.1:43210/ws')
    mocks.instances[0].trigger('open', undefined)
    await expect(p).resolves.toBe(true)
    expect(mocks.setWebUiRuntime).toHaveBeenCalledWith(true)
  })

  it('sessionStorage token 保留在同源 WS query', async () => {
    storage.set('ea-webui-k', 'APP TOKEN')
    const p = installWebBridge()
    expect(mocks.instances[0].url).toBe('ws://127.0.0.1:43210/ws?k=APP%20TOKEN')
    mocks.instances[0].trigger('open', undefined)
    await expect(p).resolves.toBe(true)
  })

  it('?k= token 落 sessionStorage 并清理 URL 的查询参数', async () => {
    location = new URL('http://127.0.0.1:43210/index?k=FROM%20QUERY&x=1')
    vi.stubGlobal('window', minimalWindow())
    const p = installWebBridge()
    expect(mocks.instances[0].url).toBe('ws://127.0.0.1:43210/ws?k=FROM%20QUERY')
    expect(storage.get('ea-webui-k')).toBe('FROM QUERY')
    expect(replaceState).toHaveBeenCalledWith(null, '', '/index?x=1')
    mocks.instances[0].trigger('open', undefined)
    await expect(p).resolves.toBe(true)
  })
})
