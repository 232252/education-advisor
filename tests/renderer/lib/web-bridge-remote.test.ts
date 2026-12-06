import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  setIpcRuntime: vi.fn(),
  setWebUiRuntime: vi.fn(),
  createRemoteTransport: vi.fn(),
  navigateToRemoteResume: vi.fn(),
}))

vi.mock('@shared/ipc-runtime', () => ({ setIpcRuntime: mocks.setIpcRuntime }))
vi.mock('../../../src/renderer/lib/runtime-env', () => ({
  setWebUiRuntime: mocks.setWebUiRuntime,
  setWebUiCapabilities: vi.fn(),
  setHostGeneration: vi.fn(),
  getWebUiClientId: () => 'remote-client',
}))
vi.mock('../../../src/renderer/lib/remote-transport', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/renderer/lib/remote-transport')>()),
  createRemoteTransport: mocks.createRemoteTransport,
  // jsdom 的 location 不可改写:跳转走注入的替身,只记下要去的地址
  navigateToRemoteResume: mocks.navigateToRemoteResume,
}))

import { installWebBridge, remoteResumeUrl } from '../../../src/renderer/lib/web-bridge'

class FakeRemoteSocket {
  readyState = 0
  closeReason: string | null = null
  sent: string[] = []
  listeners = new Map<string, (event: { data?: string }) => void>()
  addEventListener(type: string, listener: (event: { data?: string }) => void) { this.listeners.set(type, listener) }
  send(data: string) { this.sent.push(data) }
  close() { this.readyState = 3 }
  remoteClose() { this.readyState = 3; this.listeners.get('close')?.({}) }
  open() { this.readyState = 1; this.listeners.get('open')?.({}) }
  message(data: string) { this.listeners.get('message')?.({ data }) }
}

function setSession() {
  sessionStorage.setItem('ea-remote-session', JSON.stringify({
    viewerPrivateKey: { kty: 'EC', crv: 'P-256' },
    claim: {
      deviceId: 'device-1', epoch: 3, devicePublicKey: 'pub', hostEphemeralPublicKey: 'eph',
      hostSignature: 'sig', pairingCode: 'code', expiresAt: Math.floor(Date.now() / 1000) + 60, iceServers: [], allowRelay: true,
    },
  }))
}

describe('web-bridge remote mode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    window.history.replaceState(null, '', '/app/device-1/#/chat')
    vi.stubGlobal('WebSocket', class { constructor() { throw new Error('local WebSocket must not be used') } })
  })

  it('仅远程页安装 socket-like transport,保留原始 JSON RPC', async () => {
    setSession()
    const socket = new FakeRemoteSocket()
    mocks.createRemoteTransport.mockReturnValue(socket)
    const promise = installWebBridge()
    expect(mocks.createRemoteTransport).toHaveBeenCalledTimes(1)
    socket.open()
    await expect(promise).resolves.toBe(true)
    const runtime = mocks.setIpcRuntime.mock.calls.at(-1)![0]
    const result = runtime.invoke('db:query', 1)
    expect(JSON.parse(socket.sent[0])).toMatchObject({ type: 'invoke', channel: 'db:query', args: [1], clientId: 'remote-client' })
    socket.message(JSON.stringify({ id: '1', type: 'result', data: 'ok' }))
    await expect(result).resolves.toBe('ok')
  })

  it('远程受控下载自动加 /app/<id> 前缀', async () => {
    setSession()
    const socket = new FakeRemoteSocket()
    mocks.createRemoteTransport.mockReturnValue(socket)
    const promise = installWebBridge()
    socket.open()
    await promise
    const runtime = mocks.setIpcRuntime.mock.calls.at(-1)![0]
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    try {
      const result = runtime.invoke('reports:download')
      socket.message(JSON.stringify({ id: '1', type: 'result', data: { download: { url: '/download?ticket=t' } } }))
      await result
      expect(click).toHaveBeenCalledTimes(1)
      expect((click.mock.instances[0] as HTMLAnchorElement).href).toContain('/app/device-1/download?ticket=t')
    } finally {
      click.mockRestore()
    }
  })

  it('revoke/terminal 后关闭连接不自动重连抢回', async () => {
    vi.useFakeTimers()
    try {
      setSession()
      const socket = new FakeRemoteSocket()
      mocks.createRemoteTransport.mockReturnValue(socket)
      const promise = installWebBridge()
      socket.open()
      await promise
      sessionStorage.setItem('ea-remote-terminal-session', JSON.stringify({ deviceId: 'device-1', epoch: 3 }))
      socket.remoteClose()
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.createRemoteTransport).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('远程页缺少有效 session 时拒装,绝不降级本地 WS', async () => {
    await expect(installWebBridge()).resolves.toBe(false)
    expect(mocks.createRemoteTransport).not.toHaveBeenCalled()
  })

  describe('连接被中继关闭后交给恢复页', () => {
    const navigate = mocks.navigateToRemoteResume
    const navigation = () => navigate.mock.calls.at(-1)?.[0]

    /** 每次重连给一个新的替身(与真实桥一致);返回第一条。 */
    function openRemote(): { socket: FakeRemoteSocket; promise: Promise<boolean> } {
      const sockets: FakeRemoteSocket[] = []
      mocks.createRemoteTransport.mockImplementation(() => {
        const created = new FakeRemoteSocket()
        sockets.push(created)
        return created
      })
      const promise = installWebBridge()
      sockets[0]!.open()
      return { socket: sockets[0]!, promise }
    }

    it.each([
      ['device-offline', 'device-offline'],
      ['session-ended', 'ended'],
      ['replaced', 'replaced'],
      ['owner', 'owner'],
      ['key-revoked', 'key-revoked'],
    ] as const)('原因 %s:跳到 /resume 并带上 reason=%s,不再在应用里重连', async (reason, expected) => {
      vi.useFakeTimers()
      try {
        setSession()
        const { socket, promise } = openRemote()
        await expect(promise).resolves.toBe(true)
        socket.closeReason = reason
        socket.remoteClose()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(navigate).toHaveBeenCalledTimes(1)
        expect(navigation()).toBe(`/resume?deviceId=device-1&reason=${expected}`)
        // 那条会话已经不在了:不拿它重连
        expect(mocks.createRemoteTransport).toHaveBeenCalledTimes(1)
      } finally {
        vi.useRealTimers()
      }
    })

    it('重连时握手没成功、探测到会话已失效(401):交给恢复页', async () => {
      vi.useFakeTimers()
      try {
        setSession()
        const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
          status: 401,
          ok: false,
        }))
        vi.stubGlobal('fetch', fetchMock)
        const { socket, promise } = openRemote()
        await promise
        // 手机网络切换:旧连接断开(没有原因),桥用同一条会话重连
        socket.remoteClose()
        await vi.advanceTimersByTimeAsync(600)
        expect(mocks.createRemoteTransport).toHaveBeenCalledTimes(2)
        // 重连的那条握手都没成功(浏览器只给 1006,看不到 401):靠探测分清
        const retry = mocks.createRemoteTransport.mock.results.at(-1)!.value as FakeRemoteSocket
        retry.remoteClose()
        await vi.advanceTimersByTimeAsync(60_000)
        // 请求头:带 Cookie、同源、不缓存
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect(fetchMock.mock.calls[0]![0]).toBe('/app/device-1/')
        expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'HEAD', cache: 'no-store', credentials: 'same-origin' })
        expect(navigate).toHaveBeenCalledTimes(1)
        expect(navigation()).toBe('/resume?deviceId=device-1&reason=ended')
      } finally {
        vi.unstubAllGlobals()
        vi.useRealTimers()
      }
    })

    it.each([
      ['手机没网', async () => { throw new TypeError('Failed to fetch') }],
      ['会话仍然有效', async () => ({ status: 200, ok: true })],
      ['电脑隧道暂时不通', async () => ({ status: 502, ok: false })],
    ])('重连时握手没成功,但%s:照常退避重连,不跳走', async (_label, respond) => {
      vi.useFakeTimers()
      try {
        setSession()
        vi.stubGlobal('fetch', vi.fn(respond))
        const { socket, promise } = openRemote()
        await promise
        socket.remoteClose()
        await vi.advanceTimersByTimeAsync(600)
        const retry = mocks.createRemoteTransport.mock.results.at(-1)!.value as FakeRemoteSocket
        retry.remoteClose()
        await vi.advanceTimersByTimeAsync(60_000)
        expect(navigate).not.toHaveBeenCalled()
        expect(mocks.createRemoteTransport.mock.calls.length).toBeGreaterThanOrEqual(3)
      } finally {
        vi.unstubAllGlobals()
        vi.useRealTimers()
      }
    })

    it('恢复页地址:设备号转义,原因原样带过去', () => {
      expect(remoteResumeUrl('a/b c', 'owner')).toBe('/resume?deviceId=a%2Fb%20c&reason=owner')
      expect(remoteResumeUrl('device-1', 'ended')).toBe('/resume?deviceId=device-1&reason=ended')
    })
  })
})
