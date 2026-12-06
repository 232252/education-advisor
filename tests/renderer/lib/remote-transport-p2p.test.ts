import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteCloseReason } from '../../../src/renderer/lib/remote-transport'
import type { RemoteBrowserSession, RemoteInnerMessage } from '../../../src/shared/remote-protocol'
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
  connectionState = 'new'
  closed = false
  listeners = new Map<string, Array<() => void>>()
  constructor(config: RTCConfiguration) { this.iceServers = config.iceServers ?? []; FakePeer.instances.push(this) }
  addEventListener(type: string, listener: () => void) {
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
  close() { this.closed = true; this.connectionState = 'closed' }
}

const flush = () => vi.waitFor(() => expect(FakeSocket.instances.length).toBeGreaterThan(0))

type AgentView = RemoteSecureChannel
type Decoded = RemoteInnerMessage & { index: number; seq: number }

function isHandover(frame: RemoteInnerMessage, step: string): boolean {
  return (
    frame.kind === 'signal' &&
    typeof frame.payload === 'object' &&
    frame.payload !== null &&
    (frame.payload as { type?: string; step?: string }).type === 'handover' &&
    (frame.payload as { step?: string }).step === step
  )
}

function rpcText(frame: RemoteInnerMessage): string {
  return frame.kind === 'rpc' ? frame.payload : ''
}

function signalText(frame: RemoteInnerMessage): string {
  if (frame.kind !== 'signal' || typeof frame.payload !== 'object' || frame.payload === null) return ''
  const signal = frame.payload as { type?: string; step?: string }
  return signal.step ? `${signal.type}/${signal.step}` : (signal.type ?? '')
}

/**
 * 测试里扮演 Agent:按发送顺序解码 WSS 上的 secure frame,每帧只解一次——
 * 接收端要求序号严格递增,重复解同一帧会被当成重放拒绝。
 * 注意 vi.waitFor 重试时会推进假时钟,依赖精确时间的断言不要夹在 await 里。
 */
function wssReader(host: AgentView) {
  let cursor = 0
  const frames: Decoded[] = []
  const next = async (): Promise<Decoded | null> => {
    const ws = FakeSocket.instances[0]
    if (!ws || cursor >= ws.sent.length) return null
    const index = cursor++
    const frame = await host.decode(ws.sent[index]!)
    const decoded = { ...frame, index, seq: JSON.parse(ws.sent[index]!).seq as number }
    frames.push(decoded)
    return decoded
  }
  /** 等到第一条满足条件的帧(途中按顺序把前面的帧也解掉,都记在 frames 里)。 */
  const await_ = async (match: (frame: Decoded) => boolean, label = ''): Promise<Decoded> => {
    let found: Decoded | null = null
    await vi.waitFor(async () => {
      for (let frame = await next(); frame && !found; ) {
        if (match(frame)) found = frame
        else frame = await next()
      }
      if (!found) {
        const seen = frames
          .map((frame) => `${frame.index}:seq${frame.seq}:${rpcText(frame) || signalText(frame)}`)
          .join(' ')
        throw new Error(`${label || 'frame'} not seen; decoded so far: ${seen}`)
      }
    })
    return found as Decoded
  }
  const strictlyIncreasing = () => frames.every((frame, i) => i === 0 || frame.seq > frames[i - 1]!.seq)
  return { next, await: await_, frames, strictlyIncreasing, get index() { return cursor } }
}

/** 打开信令并等 P2P 起来。 */
async function openSignaling() {
  await flush()
  const ws = FakeSocket.instances[0]
  ws.open()
  await vi.waitFor(() => expect(FakePeer.instances).toHaveLength(1))
  return { ws, peer: FakePeer.instances[0], channel: FakePeer.instances[0].channel }
}

describe('remote transport', () => {
  let session: RemoteBrowserSession
  let host: AgentView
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
    host = await RemoteSecureChannel.create(session, webcrypto.subtle, 'd2c')
  })
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('默认中继优先:信令一建立就可用,不等 P2P', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    expect(transport.readyState).toBe(0)
    FakeSocket.instances[0].open()
    // 同步就已可用:扫码后不用再等 9 秒
    expect(transport.readyState).toBe(1)
    expect(transport.mode).toBe('relay')
    const reader = wssReader(host)
    // P2P 在后台照常起手:SDP offer 经同一条 WSS 发出
    const sdpOffer = await reader.await((frame) => frame.kind === 'signal', 'sdp offer')
    await vi.waitFor(() => expect(FakePeer.instances).toHaveLength(1))
    expect(FakePeer.instances[0].iceServers).toEqual(session.claim.iceServers)
    // 中继上的 rpc 不等 P2P,序号紧接在信令之后
    transport.send('{"id":"1"}')
    const rpc = await reader.await((frame) => rpcText(frame) === '{"id":"1"}', 'rpc')
    expect(rpc.seq).toBeGreaterThan(sdpOffer.seq)
    expect(reader.strictlyIncreasing()).toBe(true)
    transport.close()
  })

  it('同一条会话里信令断开重连:上行序号接着数,对端不会把重连后的帧当成重放丢掉', async () => {
    const first = createRemoteTransport(session)
    await flush()
    const firstSocket = FakeSocket.instances[0]!
    firstSocket.open()
    first.send('{"id":"1"}')
    first.send('{"id":"2"}')
    const reader = wssReader(host)
    await reader.await((frame) => rpcText(frame) === '{"id":"1"}', 'rpc 1')
    await reader.await((frame) => rpcText(frame) === '{"id":"2"}', 'rpc 2')
    const lastSeq = reader.frames.at(-1)!.seq
    // 网络切换:信令断开(非终态)。桥稍后用同一份会话重建一条通道。
    firstSocket.remoteClose(1006)
    const second = createRemoteTransport(session)
    await vi.waitFor(() => expect(FakeSocket.instances.length).toBe(2))
    const secondSocket = FakeSocket.instances[1]!
    secondSocket.open()
    second.send('{"id":"3"}')
    await vi.waitFor(() => expect(secondSocket.sent.length).toBeGreaterThan(0))
    // 旧实现里新通道的序号从 1 重来,电脑端那边按重放拒绝——手机上表现为「点了没反应」。
    const frame = JSON.parse(secondSocket.sent[0]!) as { seq: number }
    expect(frame.seq).toBeGreaterThan(lastSeq)
    await expect(host.decode(secondSocket.sent[0]!)).resolves.toEqual({ kind: 'rpc', payload: '{"id":"3"}' })
    second.close()
  })

  it('P2P 打通后经握手无感切换:offer → ready → go,暂存帧依序补发,WSS 上不再有上行', async () => {
    const transport = createRemoteTransport(session)
    const opens: unknown[] = []
    transport.addEventListener('open', () => opens.push(1))
    const reader = wssReader(host)
    const { ws, channel } = await openSignaling()
    expect(opens).toHaveLength(1)
    transport.send('before')
    channel.open()
    const offer = await reader.await((frame) => isHandover(frame, 'offer'))
    const sentAtOffer = ws.sent.length
    // offer 是 WSS 上最后一条上行:SDP offer 与 before 这条 rpc 都在它之前发出
    expect(offer.index).toBe(sentAtOffer - 1)
    expect(reader.frames.some((frame) => rpcText(frame) === 'before')).toBe(true)
    expect(reader.strictlyIncreasing()).toBe(true)

    // 握手期间的上行不落到任何通道上
    transport.send('held-1')
    transport.send('held-2')
    await vi.advanceTimersByTimeAsync(50)
    expect(ws.sent.length).toBe(sentAtOffer)
    expect(channel.sent).toHaveLength(0)

    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: true }))
    await vi.waitFor(() => expect(channel.sent).toHaveLength(3))
    expect(transport.mode).toBe('p2p')
    expect(transport.readyState).toBe(1)
    // 只切通道,不对上层表现为断开重连
    expect(opens).toHaveLength(1)
    // go 是 DataChannel 上的第一条;随后是暂存的两帧,序号都大于 offer 且递增
    const viaChannel = [
      await host.decode(channel.sent[0]!),
      await host.decode(channel.sent[1]!),
      await host.decode(channel.sent[2]!),
    ]
    expect(isHandover(viaChannel[0]!, 'go')).toBe(true)
    expect(viaChannel.slice(1).map(rpcText)).toEqual(['held-1', 'held-2'])
    const seqs = channel.sent.map((raw) => JSON.parse(raw).seq as number)
    expect(seqs[0]).toBeGreaterThan(offer.seq)
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b))
    // offer 是 WSS 上最后一条上行
    expect(ws.sent.length).toBe(sentAtOffer)

    // 切换后的上行只走 DataChannel
    transport.send('after')
    await vi.waitFor(() => expect(channel.sent).toHaveLength(4))
    expect(ws.sent.length).toBe(sentAtOffer)
    expect(rpcText(await host.decode(channel.sent[3]!))).toBe('after')
    transport.close()
  })

  it('握手期间经 DataChannel 到达的下行帧照常派发,序号与 ready 衔接', async () => {
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { ws, channel } = await openSignaling()
    channel.open()
    await reader.await((frame) => isHandover(frame, 'offer'))
    const received: string[] = []
    transport.addEventListener('message', (event) => {
      if (event.data) received.push(event.data)
    })
    // Agent 的行为:回 ready 之后下行只走 DataChannel
    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: true }))
    channel.message(await host.encode({ kind: 'rpc', payload: '{"id":"d2c-1"}' }))
    channel.message(await host.encode({ kind: 'rpc', payload: '{"id":"d2c-2"}' }))
    await vi.waitFor(() => expect(received).toEqual(['{"id":"d2c-1"}', '{"id":"d2c-2"}']))
    await vi.waitFor(() => expect(transport.mode).toBe('p2p'))
    transport.close()
  })

  it('握手 3 秒没完成:留在中继,暂存帧依序补发,关掉 P2P', async () => {
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { ws, channel, peer } = await openSignaling()
    channel.open()
    const offer = await reader.await((frame) => isHandover(frame, 'offer'), 'offer')
    const sentAtOffer = ws.sent.length
    transport.send('held-1')
    transport.send('held-2')
    await vi.advanceTimersByTimeAsync(3000)
    expect(transport.mode).toBe('relay')
    expect(transport.readyState).toBe(1)
    expect(peer.closed).toBe(true)
    const first = await reader.await((frame) => rpcText(frame) === 'held-1', 'held-1')
    const second = await reader.await((frame) => rpcText(frame) === 'held-2', 'held-2')
    expect(first.seq).toBeGreaterThan(offer.seq)
    expect(second.seq).toBe(first.seq + 1)
    // 之后再发直接走中继,不再被暂存
    transport.send('later')
    const later = await reader.await((frame) => rpcText(frame) === 'later')
    expect(later.seq).toBe(second.seq + 1)
    expect(sentAtOffer).toBe(offer.index + 1)
    transport.close()
  })

  it('Agent 拒绝切换(ready ok=false):留在中继并补发暂存帧', async () => {
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { ws, channel } = await openSignaling()
    channel.open()
    await reader.await((frame) => isHandover(frame, 'offer'))
    transport.send('held')
    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: false }))
    await reader.await((frame) => rpcText(frame) === 'held')
    expect(transport.mode).toBe('relay')
    expect(transport.readyState).toBe(1)
    transport.close()
  })

  it('中继优先时 P2P 迟迟打不通:30 秒后关掉 PeerConnection,中继上的连接不受影响', async () => {
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { peer } = await openSignaling()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(peer.closed).toBe(true)
    expect(transport.mode).toBe('relay')
    expect(transport.readyState).toBe(1)
    transport.send('still-relay')
    await reader.await((frame) => rpcText(frame) === 'still-relay')
    transport.close()
  })

  it('运行中 DataChannel 断开:先发 fallback 再退回中继,上行继续且序号连续', async () => {
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { ws, channel } = await openSignaling()
    channel.open()
    await reader.await((frame) => isHandover(frame, 'offer'))
    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: true }))
    await vi.waitFor(() => expect(transport.mode).toBe('p2p'))
    channel.remoteClose()
    await vi.waitFor(() => expect(transport.mode).toBe('relay'))
    expect(transport.readyState).toBe(1)
    const fallback = await reader.await((frame) => isHandover(frame, 'fallback'))
    const goSeq = JSON.parse(channel.sent[0]!).seq as number
    expect(fallback.seq).toBeGreaterThan(goSeq)
    transport.send('back-on-relay')
    const back = await reader.await((frame) => rpcText(frame) === 'back-on-relay')
    expect(back.seq).toBe(fallback.seq + 1)
    transport.close()
  })

  it('中继优先时 P2P 建不起来(PeerConnection 失败):留在中继', async () => {
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { peer } = await openSignaling()
    peer.connectionState = 'failed'
    for (const fn of peer.listeners.get('connectionstatechange') ?? []) fn()
    expect(transport.mode).toBe('relay')
    expect(transport.readyState).toBe(1)
    transport.send('rpc')
    await reader.await((frame) => rpcText(frame) === 'rpc')
    transport.close()
  })

  it('P2P 优先路径(中继不可用):使用 claim.iceServers 与 ea-remote-v1 DataChannel,握手后才接管', async () => {
    session.claim.allowRelay = false
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { ws, channel, peer } = await openSignaling()
    expect(ws.url).toMatch(/\/app\/device-1\/ws$/)
    expect(peer.iceServers).toEqual(session.claim.iceServers)
    expect(transport.readyState).toBe(0)
    channel.open()
    const offer = await reader.await((frame) => isHandover(frame, 'offer'))
    // 握手完成前对上层仍未连接
    expect(transport.readyState).toBe(0)
    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: true }))
    await vi.waitFor(() => expect(transport.readyState).toBe(1))
    expect(transport.mode).toBe('p2p')
    transport.send('{"id":"1"}')
    await vi.waitFor(() => expect(channel.sent).toHaveLength(2))
    expect(isHandover(await host.decode(channel.sent[0]!), 'go')).toBe(true)
    expect(rpcText(await host.decode(channel.sent[1]!))).toBe('{"id":"1"}')
    // 切过去的上行序号大于 offer
    const seqs = channel.sent.map((raw) => JSON.parse(raw).seq as number)
    expect(seqs[0]).toBeGreaterThan(offer.seq)
    transport.close()
  })

  it('DataChannel 收到 d2c secure frame 后解密并派发原始 RPC', async () => {
    session.claim.allowRelay = false
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { ws, channel } = await openSignaling()
    channel.open()
    await reader.await((frame) => isHandover(frame, 'offer'))
    const received: string[] = []
    transport.addEventListener('message', (event) => {
      if (event.data) received.push(event.data)
    })
    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: true }))
    await vi.waitFor(() => expect(transport.mode).toBe('p2p'))
    const rpc = JSON.stringify({ id: 'rpc-1', type: 'result', data: 'ok' })
    channel.message(await host.encode({ kind: 'rpc', payload: rpc }))
    await vi.waitFor(() => expect(received).toEqual([rpc]))
    expect(JSON.parse(received[0]!)).toMatchObject({ id: 'rpc-1', type: 'result', data: 'ok' })
    transport.close()
  })

  it('DataChannel 使用 TURN candidate 时发布 turn 模式事件', async () => {
    session.claim.allowRelay = false
    const transport = createRemoteTransport(session)
    const reader = wssReader(host)
    const { ws, channel } = await openSignaling()
    const modes: string[] = []
    window.addEventListener('ea:remote-transport', (event) => modes.push((event as CustomEvent<{ mode: string }>).detail.mode))
    channel.open()
    await reader.await((frame) => isHandover(frame, 'offer'))
    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: true }))
    await vi.waitFor(() => expect(transport.mode).toBe('p2p'))
    await vi.advanceTimersByTimeAsync(500)
    await vi.waitFor(() => expect(transport.mode).toBe('turn'))
    expect(modes).toEqual(['p2p', 'turn'])
    transport.close()
  })

  it('关闭升级(p2pUpgrade=false)时回到旧行为:9 秒未开 DataChannel 则回退同一加密 WSS', async () => {
    const transport = createRemoteTransport(session, { p2pTimeoutMs: 9000, p2pUpgrade: false })
    const reader = wssReader(host)
    // 这里不能夹 vi.waitFor:它重试时会推进假时钟,把 9 秒的边界冲掉
    await flush()
    FakeSocket.instances[0].open()
    await vi.advanceTimersByTimeAsync(8999)
    expect(transport.readyState).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(transport.mode).toBe('relay')
    expect(transport.readyState).toBe(1)
    expect(FakeSocket.instances).toHaveLength(1)
    transport.send('rpc')
    const rpc = await reader.await((frame) => rpcText(frame) === 'rpc')
    expect(rpc.seq).toBe(2)
    transport.close()
  })

  it('P2P 运行中关闭会发 fallback、清除 active 并回退 WSS', async () => {
    const transport = createRemoteTransport(session, { p2pTimeoutMs: 9000, p2pUpgrade: false })
    const reader = wssReader(host)
    const { ws, channel } = await openSignaling()
    channel.open()
    await reader.await((frame) => isHandover(frame, 'offer'))
    ws.message(await host.encodeSignal({ type: 'handover', step: 'ready', ok: true }))
    await vi.waitFor(() => expect(transport.mode).toBe('p2p'))
    channel.remoteClose()
    await vi.waitFor(() => expect(transport.mode).toBe('relay'))
    expect(transport.readyState).toBe(1)
    const fallback = await reader.await((frame) => isHandover(frame, 'fallback'))
    transport.send('after-p2p-close')
    const after = await reader.await((frame) => rpcText(frame) === 'after-p2p-close')
    expect(after.seq).toBe(fallback.seq + 1)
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
    FakeSocket.instances[0].message(await host.encodeSignal({ type: 'revoked', reason: 'replaced' }))
    await vi.waitFor(() => expect(transport.readyState).toBe(3))
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).toBeNull()
  })

  it('加密 signal 可转发 offer,不泄漏给 socket-like message', async () => {
    const transport = createRemoteTransport(session, { p2pTimeoutMs: 9000, p2pUpgrade: false })
    await flush()
    FakeSocket.instances[0].open()
    await vi.waitFor(() => expect(FakeSocket.instances[0].sent.length).toBeGreaterThan(0))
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

  it('中继带着原因关闭(4001–4005):通道记下原因、这条会话终止——桥据此跳到恢复页', async () => {
    const cases: Array<[number, RemoteCloseReason]> = [
      [4001, 'replaced'], [4002, 'owner'], [4003, 'key-revoked'], [4004, 'device-offline'], [4005, 'session-ended'],
    ]
    for (const [code, reason] of cases) {
      FakeSocket.instances = []
      sessionStorage.clear()
      const transport = createRemoteTransport(session)
      await flush()
      FakeSocket.instances[0].open()
      FakeSocket.instances[0].remoteClose(code)
      expect(transport.closeReason).toBe(reason)
      expect(transport.readyState).toBe(3)
      sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
      expect(readRemoteBrowserSession()).toBeNull()
    }
  })

  it('断网(1006)不算中继的明确关闭:没有原因、会话不作废,桥照常用同一条会话重连', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    FakeSocket.instances[0].open()
    FakeSocket.instances[0].remoteClose(1006)
    expect(transport.closeReason).toBeNull()
    expect(transport.readyState).toBe(3)
    sessionStorage.setItem('ea-remote-session', JSON.stringify(session))
    expect(readRemoteBrowserSession()).not.toBeNull()
  })

  it('旧中继的 1008 照旧当「已被撤销」,但不带原因(旧中继没有恢复页,桥不会乱跳)', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    FakeSocket.instances[0].open()
    FakeSocket.instances[0].remoteClose(1008)
    expect(transport.closeReason).toBeNull()
    expect(transport.readyState).toBe(3)
    expect(transport.error).toContain('controller session revoked')
  })

  it('中继的明文 controller.revoked 通知:按通知里的原因收尾(关闭帧可能没送到)', async () => {
    const transport = createRemoteTransport(session)
    await flush()
    FakeSocket.instances[0].open()
    FakeSocket.instances[0].message(JSON.stringify({ type: 'controller.revoked', epoch: 7, reason: 'key-revoked' }))
    await vi.waitFor(() => expect(transport.readyState).toBe(3))
    expect(transport.closeReason).toBe('key-revoked')
  })
})
