import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteBrowserSession } from '../../../src/renderer/lib/remote-transport'
import {
  RemoteSecureChannel,
  createRemoteTransport,
  readRemoteBrowserSession,
} from '../../../src/renderer/lib/remote-transport'

async function makeSession(): Promise<RemoteBrowserSession> {
  const viewer = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  const host = await webcrypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  return {
    viewerPrivateKey: await webcrypto.subtle.exportKey('jwk', viewer.privateKey),
    claim: {
      deviceId: 'device-1', epoch: 7, devicePublicKey: '', pairingCode: 'test-code',
      hostEphemeralPublicKey: Buffer.from(await webcrypto.subtle.exportKey('spki', host.publicKey)).toString('base64url'),
      hostSignature: '', expiresAt: Math.floor(Date.now() / 1000) + 60, iceServers: [{ urls: 'turn:relay.example' }], allowRelay: true,
    },
  }
}

class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  sent: string[] = []
  listeners = new Map<string, Array<(event: { data?: string; code?: number }) => void>>()
  constructor(readonly url: string) { FakeSocket.instances.push(this) }
  addEventListener(type: string, listener: (event: { data?: string; code?: number }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  send(data: string) { this.sent.push(data) }
  close() { this.readyState = 3 }
  open() { this.readyState = 1; for (const fn of this.listeners.get('open') ?? []) fn({}) }
  remoteClose(code = 1000) { this.readyState = 3; for (const fn of this.listeners.get('close') ?? []) fn({ code }) }
  message(data: string) { for (const fn of this.listeners.get('message') ?? []) fn({ data }) }
}

class FakeChannel {
  readyState = 'connecting'
  sent: string[] = []
  listeners = new Map<string, Array<(event: { data?: string }) => void>>()
  addEventListener(type: string, listener: (event: { data?: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  send(data: string) { this.sent.push(data) }
  close() { this.readyState = 'closed' }
  remoteClose() { this.readyState = 'closed'; for (const fn of this.listeners.get('close') ?? []) fn({}) }
  open() { this.readyState = 'open'; for (const fn of this.listeners.get('open') ?? []) fn({}) }
  message(data: string) { for (const fn of this.listeners.get('message') ?? []) fn({ data }) }
}

class FakePeer {
  static instances: FakePeer[] = []
  channel = new FakeChannel()
  iceServers: RTCIceServer[] = []
  localDescription: RTCSessionDescription | null = null
  listeners = new Map<string, Array<(event: { candidate?: { toJSON(): RTCIceCandidateInit } }) => void>>()
  constructor(config: RTCConfiguration) { this.iceServers = config.iceServers ?? []; FakePeer.instances.push(this) }
  addEventListener(type: string, listener: (event: { candidate?: { toJSON(): RTCIceCandidateInit } }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  createDataChannel() { return this.channel }
  async createOffer() { return { type: 'offer' as const, sdp: 'test-offer' } }
  async setLocalDescription(offer: RTCSessionDescriptionInit) { this.localDescription = { type: offer.type!, sdp: offer.sdp! } }
  async setRemoteDescription() {}
  async addIceCandidate() {}
  async getConnectionStats() {
    return new Map([
      ['pair', { type: 'candidate-pair', state: 'succeeded', localCandidateId: 'local', remoteCandidateId: 'remote' }],
      ['local', { type: 'local-candidate', candidateType: 'relay' }],
      ['remote', { type: 'remote-candidate', candidateType: 'host' }],
    ])
  }
  close() {}
}

const flush = () => vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0))

describe('remote transport', () => {
  let session: RemoteBrowserSession
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.stubGlobal('crypto', webcrypto)
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('RTCPeerConnection', FakePeer)
    FakeSocket.instances = []
    FakePeer.instances = []
    sessionStorage.clear()
    window.history.replaceState(null, '', '/app/device-1/')
    session = await makeSession()
  })
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('先尝试 P2P,使用 claim.iceServers 与 ea-remote-v1 DataChannel', async () => {
    const transport = createRemoteTransport(session, { WebSocketImpl: FakeSocket as unknown as typeof WebSocket, PeerConnectionImpl: FakePeer as unknown as typeof RTCPeerConnection })
    await flush()
    const ws = FakeSocket.instances[0]
    expect(ws.url).toMatch(/\/app\/device-1\/ws$/)
    expect(transport.readyState).toBe(0)
    ws.open()
    await vi.waitFor(() => expect(FakePeer.instances).toHaveLength(1))
    expect(FakePeer.instances[0].iceServers).toEqual(session.claim.iceServers)
    expect(transport.readyState).toBe(0)
    FakePeer.instances[0].channel.open()
    expect(transport.readyState).toBe(1)
    expect(transport.mode).toBe('p2p')
    transport.send('{"id":"1"}')
    await vi.waitFor(() => expect(FakePeer.instances[0].channel.sent).toHaveLength(1))
    transport.close()
  })

  it('DataChannel 收到 d2c secure frame 后解密并派发原始 RPC', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    FakeSocket.instances[0].open()
    await vi.waitFor(() => expect(FakePeer.instances).toHaveLength(1))
    const channel = FakePeer.instances[0].channel
    channel.open()
    expect(transport.mode).toBe('p2p')

    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    const rpc = JSON.stringify({ id: 'rpc-1', type: 'result', data: 'ok' })
    const encryptedFrame = await host.encode({ kind: 'rpc', payload: rpc })
    const received: string[] = []
    transport.addEventListener('message', (event) => {
      if (event.data) received.push(event.data)
    })

    channel.message(encryptedFrame)
    await vi.waitFor(() => expect(received).toEqual([rpc]))
    expect(JSON.parse(received[0])).toMatchObject({ id: 'rpc-1', type: 'result', data: 'ok' })
    transport.close()
  })

  it('DataChannel 使用 TURN candidate 时发布 turn 模式事件', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    FakeSocket.instances[0].open()
    await vi.waitFor(() => expect(FakePeer.instances).toHaveLength(1))
    const modes: string[] = []
    window.addEventListener('ea:remote-transport', (event) => modes.push((event as CustomEvent<{ mode: string }>).detail.mode))
    FakePeer.instances[0].channel.open()
    await vi.advanceTimersByTimeAsync(500)
    expect(transport.mode).toBe('turn')
    expect(modes).toEqual(['p2p', 'turn'])
    transport.close()
  })

  it('9 秒未开 DataChannel 则回退同一加密 WSS', async () => {
    const transport = createRemoteTransport(session, { p2pTimeoutMs: 9000 })
    await flush()
    FakeSocket.instances[0].open()
    await vi.advanceTimersByTimeAsync(8999)
    expect(transport.readyState).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(transport.mode).toBe('relay')
    expect(transport.readyState).toBe(1)
    expect(FakeSocket.instances).toHaveLength(1)
    transport.send('rpc')
    await vi.waitFor(() => expect(FakeSocket.instances[0].sent.some((raw) => JSON.parse(raw).seq === 2)).toBe(true))
    expect(JSON.parse(FakeSocket.instances[0].sent.at(-1)!)).toMatchObject({ v: 1, epoch: 7, dir: 'c2d' })
    transport.close()
  })

  it('P2P 打开后关闭会清除 active 并回退 WSS', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    FakeSocket.instances[0].open()
    await vi.waitFor(() => expect(FakePeer.instances).toHaveLength(1))
    FakePeer.instances[0].channel.open()
    expect(transport.mode).toBe('p2p')
    FakePeer.instances[0].channel.remoteClose()
    expect(transport.mode).toBe('relay')
    expect(transport.readyState).toBe(1)
    transport.send('after-p2p-close')
    await vi.waitFor(() => expect(FakeSocket.instances[0].sent.length).toBeGreaterThan(1))
    expect(JSON.parse(FakeSocket.instances[0].sent.at(-1)!)).toMatchObject({ v: 1, epoch: 7, dir: 'c2d' })
    transport.close()
  })

  it('claim.allowRelay=false 时,P2P 超时进入 terminal/offline 并给出明确原因', async () => {
    session.claim.allowRelay = false
    const transport = createRemoteTransport(session, { p2pTimeoutMs: 9000 })
    const details: Array<{ mode: string; error?: string }> = []
    window.addEventListener('ea:remote-transport', (event) => details.push((event as CustomEvent<{ mode: string; error?: string }>).detail))
    await flush()
    FakeSocket.instances[0].open()
    await vi.advanceTimersByTimeAsync(9000)
    expect(transport.mode).toBe('offline')
    expect(transport.readyState).toBe(3)
    expect(transport.error).toContain('桌面端已关闭中继回退')
    expect(details.at(-1)).toMatchObject({ mode: 'offline', error: expect.stringContaining('桌面端已关闭中继回退') })
    expect(() => transport.send('rpc')).toThrow('桌面端已关闭中继回退')
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).toBeNull()
  })

  it('被挤占后不自动抢回,同一 epoch 的 session 不再安装', async () => {
    const transport = createRemoteTransport(session, { p2pTimeoutMs: 9000 })
    await flush()
    FakeSocket.instances[0].open()
    FakeSocket.instances[0].remoteClose(1008)
    expect(transport.readyState).toBe(3)
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).toBeNull()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(FakeSocket.instances).toHaveLength(1)
  })

  it('加密 revoke signal 立即使旧 epoch 离线且不抢回', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    FakeSocket.instances[0].open()
    await vi.waitFor(() => expect(FakeSocket.instances[0].sent.length).toBeGreaterThan(0))
    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    FakeSocket.instances[0].message(await host.encodeSignal({ type: 'revoked', reason: 'replaced' }))
    await vi.waitFor(() => expect(transport.readyState).toBe(3))
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).toBeNull()
  })

  it('加密 signal 可转发 offer,不泄漏给 socket-like message', async () => {
    const transport = createRemoteTransport(session, { p2pTimeoutMs: 9000 })
    await flush()
    FakeSocket.instances[0].open()
    await vi.waitFor(() => expect(FakeSocket.instances[0].sent.length).toBeGreaterThan(0))
    const host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
    const offerFrame = FakeSocket.instances[0].sent.at(-1)!
    await expect(host.decode(offerFrame)).resolves.toMatchObject({ kind: 'signal' })
    let received: unknown
    transport.addEventListener('message', (event) => { received = event.data })
    const answer = await host.encodeSignal({ type: 'answer', sdp: 'answer' })
    FakeSocket.instances[0].message(answer)
    await flush()
    expect(received).toBeUndefined()
    transport.close()
  })
})
