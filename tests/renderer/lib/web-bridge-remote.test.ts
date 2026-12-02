import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  setIpcRuntime: vi.fn(),
  setWebUiRuntime: vi.fn(),
  createRemoteTransport: vi.fn(),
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
}))

import { installWebBridge } from '../../../src/renderer/lib/web-bridge'

class FakeRemoteSocket {
  readyState = 0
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
})
