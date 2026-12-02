// =============================================================
// 远程控制通道: /app/<deviceId>/ 专用,端到端 P-256 ECDH + AES-GCM。
// 优先 WebRTC DataChannel,9 秒未开且允许时回退同一 WSS 中继。
// 页面/上传/下载/IM 不经过这里,仍由 HTTP 中继转发。
// =============================================================

import {
  REMOTE_DEFAULT_RELAY,
  REMOTE_PROTOCOL_VERSION,
  type RemoteBrowserSession,
  type RemoteClaimResponse,
  type RemoteConnectionMode,
  type RemoteInnerMessage,
  type RemoteSecureDirection,
  type RemoteSecureFrame,
} from '@shared/remote-protocol'

const SESSION_KEY = 'ea-remote-session'
const TERMINAL_KEY = 'ea-remote-terminal-session'
const P2P_TIMEOUT_MS = 9000
const DC_LABEL = 'ea-remote-v1'

export interface RemotePageContext {
  deviceId: string
  basePath: string
}

/** HashRouter 的 hash 不属于路径;远程 base 只认单个 deviceId 段。 */
export function getRemotePageContext(
  pathname = window.location.pathname,
): RemotePageContext | null {
  const match = /^\/app\/([^/]+)\/?$/.exec(pathname)
  if (!match) return null
  let deviceId: string
  try {
    deviceId = decodeURIComponent(match[1])
  } catch {
    return null
  }
  if (!/^[A-Za-z0-9_-]+$/.test(deviceId)) return null
  return { deviceId, basePath: `/app/${encodeURIComponent(deviceId)}` }
}

/** 所有 HTTP 同源入口共用。始终返回根相对 URL,本地模式保持原样。 */
export function remoteBasePath(path: string): string {
  const remote = getRemotePageContext()
  if (!remote) return path
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith('//')) return path
  const base = remote.basePath
  if (path === base || path.startsWith(`${base}/`)) return path
  if (!path.startsWith('/')) path = `/${path}`
  return `${base}${path}`
}

export function remoteWebSocketPath(): string {
  return `${remoteBasePath('/ws')}`
}

/** 同源受控下载端点白名单,同时兼容 Host 已返回 base 的情况。 */
export function isControlledDownloadPath(pathname: string): boolean {
  const remote = getRemotePageContext()
  const base = remote?.basePath ?? ''
  const path = base && pathname.startsWith(`${base}/`) ? pathname.slice(base.length) : pathname
  return path === '/download' || /^\/downloads\/[A-Za-z0-9_-]+\/?$/.test(path)
}

export class RemoteTransportError extends Error {
  constructor(
    message: string,
    readonly terminal = false,
  ) {
    super(message)
    this.name = 'RemoteTransportError'
  }
}

function storageGet(key: string): string | null {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function storageSet(key: string, value: string): void {
  try {
    sessionStorage.setItem(key, value)
  } catch {
    /* 无痕模式禁用存储时,当前实例仍保持 terminal 状态 */
  }
}

function readJson<T>(key: string): T | null {
  const raw = storageGet(key)
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function isRemoteClaim(value: unknown): value is RemoteClaimResponse {
  if (!value || typeof value !== 'object') return false
  const claim = value as Partial<RemoteClaimResponse>
  return (
    typeof claim.deviceId === 'string' &&
    Number.isSafeInteger(claim.epoch) &&
    (claim.epoch ?? 0) > 0 &&
    typeof claim.devicePublicKey === 'string' &&
    typeof claim.hostEphemeralPublicKey === 'string' &&
    typeof claim.hostSignature === 'string' &&
    typeof claim.pairingCode === 'string' &&
    typeof claim.expiresAt === 'number' &&
    Number.isFinite(claim.expiresAt) &&
    Array.isArray(claim.iceServers)
  )
}

export function readRemoteBrowserSession(now = Date.now()): RemoteBrowserSession | null {
  const context = getRemotePageContext()
  const value = readJson<Partial<RemoteBrowserSession>>(SESSION_KEY)
  if (!context || !value || !isRemoteClaim(value.claim) || !value.viewerPrivateKey) return null
  if (value.claim.deviceId !== context.deviceId) return null
  // expiresAt 用秒(与 pairing.exp 一致);同时兼容 Go 若使用毫秒的实现。
  const expiresAtMs =
    value.claim.expiresAt < 10_000_000_000 ? value.claim.expiresAt * 1000 : value.claim.expiresAt
  if (expiresAtMs <= now) return null
  const terminal = readJson<{ deviceId?: string; epoch?: number }>(TERMINAL_KEY)
  if (terminal?.deviceId === context.deviceId && terminal.epoch === value.claim.epoch) return null
  return value as RemoteBrowserSession
}

export function markRemoteSessionTerminal(deviceId: string, epoch: number): void {
  storageSet(TERMINAL_KEY, JSON.stringify({ deviceId, epoch }))
}

export function clearRemoteBrowserSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY)
    sessionStorage.removeItem(TERMINAL_KEY)
  } catch {
    /* ignore */
  }
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('invalid base64url')
  const padded = value
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(value.length / 4) * 4, '=')
  const binary = atob(padded)
  return Uint8Array.from(binary, (c) => c.charCodeAt(0))
}

function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const MAX_SECURE_FRAME_BYTES = 1 << 20

/** 与 Go protocol.frameAssociatedData 完全一致:认证版本/epoch/seq/方向。 */
function frameAssociatedData(frame: RemoteSecureFrame): Uint8Array<ArrayBuffer> {
  const aad = new Uint8Array(20 + frame.dir.length)
  const view = new DataView(aad.buffer)
  view.setUint32(0, frame.v, true)
  view.setBigUint64(4, BigInt(frame.epoch), false)
  view.setBigUint64(12, BigInt(frame.seq), false)
  aad.set(encoder.encode(frame.dir), 20)
  return aad
}

/** 每个 epoch 一份密钥与 seq。换会话必须重新构造,不能复用旧 nonce/序号。 */
export class RemoteSecureChannel {
  private key: CryptoKey | null = null
  private sendSeq = 0
  private receiveSeq = 0

  constructor(
    readonly deviceId: string,
    readonly epoch: number,
    readonly direction: RemoteSecureDirection = 'c2d',
  ) {}

  static async create(
    session: RemoteBrowserSession,
    subtle: SubtleCrypto = crypto.subtle,
    direction: RemoteSecureDirection = 'c2d',
  ): Promise<RemoteSecureChannel> {
    const claim = session.claim
    const privateKey = await subtle.importKey(
      'jwk',
      session.viewerPrivateKey,
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    )
    const hostPublicKey = await subtle.importKey(
      'spki',
      fromBase64Url(claim.hostEphemeralPublicKey),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      [],
    )
    const bits = await subtle.deriveBits({ name: 'ECDH', public: hostPublicKey }, privateKey, 256)
    const salt = await subtle.digest(
      'SHA-256',
      concat(
        encoder.encode('ea-remote-v1\0'),
        encoder.encode(claim.deviceId),
        encoder.encode('\0'),
        encoder.encode(String(claim.epoch)),
        encoder.encode('\0'),
        encoder.encode(claim.pairingCode),
      ),
    )
    const hkdfKey = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveKey'])
    const key = await subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: encoder.encode('ea-remote-control-v1') },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
    const channel = new RemoteSecureChannel(claim.deviceId, claim.epoch, direction)
    channel.key = key
    return channel
  }

  async encode(inner: RemoteInnerMessage): Promise<string> {
    if (!this.key) throw new Error('secure channel is not ready')
    if (this.sendSeq >= Number.MAX_SAFE_INTEGER)
      throw new RemoteTransportError('sequence exhausted', true)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const seq = ++this.sendSeq
    const header: RemoteSecureFrame = {
      v: REMOTE_PROTOCOL_VERSION,
      epoch: this.epoch,
      seq,
      dir: this.direction,
      iv: toBase64Url(iv),
      data: '',
    }
    const plaintext = JSON.stringify(inner)
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: frameAssociatedData(header), tagLength: 128 },
      this.key,
      encoder.encode(plaintext),
    )
    const frame: RemoteSecureFrame = { ...header, data: toBase64Url(new Uint8Array(encrypted)) }
    const encoded = JSON.stringify(frame)
    if (encoder.encode(encoded).length > MAX_SECURE_FRAME_BYTES)
      throw new RemoteTransportError('secure frame too large', true)
    return encoded
  }

  async decode(raw: string): Promise<RemoteInnerMessage> {
    if (!this.key) throw new Error('secure channel is not ready')
    if (raw.length > MAX_SECURE_FRAME_BYTES)
      throw new RemoteTransportError('secure frame too large', true)
    let frame: RemoteSecureFrame
    try {
      frame = JSON.parse(raw) as RemoteSecureFrame
    } catch {
      throw new RemoteTransportError('invalid secure frame', true)
    }
    const keys = frame && typeof frame === 'object' ? Object.keys(frame).sort() : []
    if (
      !frame ||
      keys.join(',') !== 'data,dir,epoch,iv,seq,v' ||
      frame.v !== REMOTE_PROTOCOL_VERSION ||
      frame.epoch !== this.epoch ||
      frame.dir !== (this.direction === 'c2d' ? 'd2c' : 'c2d') ||
      !Number.isSafeInteger(frame.seq) ||
      frame.seq <= 0 ||
      frame.seq <= this.receiveSeq ||
      typeof frame.iv !== 'string' ||
      typeof frame.data !== 'string'
    ) {
      throw new RemoteTransportError('secure frame rejected', true)
    }
    let iv: Uint8Array<ArrayBuffer>
    let data: Uint8Array<ArrayBuffer>
    try {
      iv = fromBase64Url(frame.iv)
      data = fromBase64Url(frame.data)
    } catch {
      throw new RemoteTransportError('invalid secure frame encoding', true)
    }
    if (iv.length !== 12 || data.length < 16)
      throw new RemoteTransportError('invalid secure frame length', true)
    // 先占用序号再异步解密,防止并发重复帧都通过检查。
    this.receiveSeq = frame.seq
    let plain: ArrayBuffer
    try {
      plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: frameAssociatedData(frame), tagLength: 128 },
        this.key,
        data,
      )
    } catch {
      throw new RemoteTransportError('secure frame authentication failed', true)
    }
    let inner: RemoteInnerMessage
    try {
      inner = JSON.parse(decoder.decode(plain)) as RemoteInnerMessage
    } catch {
      throw new RemoteTransportError('invalid secure inner message', true)
    }
    if (!inner || (inner.kind !== 'rpc' && inner.kind !== 'signal')) {
      throw new RemoteTransportError('invalid secure inner message', true)
    }
    if (inner.kind === 'rpc' && typeof inner.payload !== 'string') {
      throw new RemoteTransportError('invalid secure RPC payload', true)
    }
    return inner
  }

  encodeSignal(payload: unknown): Promise<string> {
    return this.encode({ kind: 'signal', payload })
  }
}

export interface SocketLikeTransport {
  readonly readyState: number
  send(data: string): void
  close(): void
  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: Event) => void,
  ): void
}

export interface RemoteTransport extends SocketLikeTransport {
  readonly mode: RemoteConnectionMode
  readonly error: string | null
}

interface TransportOptions {
  WebSocketImpl?: typeof WebSocket
  PeerConnectionImpl?: typeof RTCPeerConnection
  p2pTimeoutMs?: number
}

type Event = { data?: string; error?: string }

export const RELAY_DISABLED_ERROR =
  '桌面端已关闭中继回退，无法建立远程控制通道。请先在桌面端开启「允许 WSS 中继回退」或恢复 P2P/TURN 连接。'

class SocketEvents {
  readyState = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: Event) => void) | null = null
  onclose: ((event: Event) => void) | null = null
  onerror: ((event: Event) => void) | null = null

  addEventListener(
    type: 'open' | 'message' | 'close' | 'error',
    listener: (event: Event) => void,
  ): void {
    if (type === 'open') this.onopen = listener
    else if (type === 'message') this.onmessage = listener
    else if (type === 'close') this.onclose = listener
    else this.onerror = listener
  }
}

/** 原始 /app/<id>/ws:仅承载 secure frame,不参与全局 WebSocket 补丁。 */
export class WebSocketTransport extends SocketEvents implements SocketLikeTransport {
  private socket: WebSocket | null = null
  private sealed = false

  constructor(
    url: string,
    onRawMessage: (raw: string) => void,
    onOpen: () => void,
    onClose: (terminal: boolean) => void,
    WebSocketImpl: typeof WebSocket = WebSocket,
  ) {
    super()
    this.socket = new WebSocketImpl(url)
    this.socket.addEventListener('open', () => {
      if (this.sealed) return
      this.readyState = 1
      onOpen()
      this.onopen?.({})
    })
    this.socket.addEventListener('message', (event) => {
      if (!this.sealed) onRawMessage(String(event.data))
    })
    this.socket.addEventListener('close', (event) => {
      if (this.sealed) return
      this.sealed = true
      this.readyState = 3
      onClose(event.code === 1008 || event.code === 4001 || event.code === 4003)
      this.onclose?.({})
    })
    this.socket.addEventListener('error', () => {
      if (!this.sealed) this.onerror?.({})
    })
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('WebSocket is not open')
    this.socket?.send(data)
  }

  close(): void {
    if (this.sealed) return
    this.sealed = true
    this.readyState = 3
    this.socket?.close()
    this.onclose?.({})
  }
}

/** 单条 DataChannel 封装;信令仍走 WSS,数据不经过中继服务器。 */
export class WebRtcDataChannelTransport extends SocketEvents implements SocketLikeTransport {
  readonly channel: RTCDataChannel
  readonly mode: RemoteConnectionMode

  constructor(
    channel: RTCDataChannel,
    private onRawMessage: (raw: string) => void,
    mode: RemoteConnectionMode = 'p2p',
  ) {
    super()
    this.channel = channel
    this.mode = mode
    channel.addEventListener('open', () => {
      this.readyState = 1
      this.onopen?.({})
    })
    channel.addEventListener('message', (event) => {
      const raw = String(event.data)
      // 与 WSS 相同:DataChannel 承载的仍是 secure frame,不能直接透传密文。
      this.onRawMessage(raw)
    })
    const closed = () => {
      if (this.readyState === 3) return
      this.readyState = 3
      this.onclose?.({})
    }
    channel.addEventListener('close', closed)
    channel.addEventListener('error', () => this.onerror?.({}))
  }

  send(data: string): void {
    if (this.channel.readyState !== 'open') throw new Error('DataChannel is not open')
    this.channel.send(data)
  }

  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.channel.close()
    this.onclose?.({})
  }
}

class RemoteControlTransport extends SocketEvents implements RemoteTransport {
  mode: RemoteConnectionMode = 'offline'
  error: string | null = null
  private active: SocketLikeTransport | null = null
  private signaling: WebSocketTransport | null = null
  private peer: RTCPeerConnection | null = null
  private pendingIce: RTCIceCandidateInit[] = []
  private p2p: WebRtcDataChannelTransport | null = null
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private queue: string[] = []
  private secure: RemoteSecureChannel
  private encryptionQueue: Promise<unknown> = Promise.resolve()

  constructor(
    private url: string,
    secure: RemoteSecureChannel,
    private session: RemoteBrowserSession,
    private options: TransportOptions,
  ) {
    super()
    this.secure = secure
    void this.start()
  }

  private async start(): Promise<void> {
    try {
      this.secure = await RemoteSecureChannel.create(this.session)
      if (!this.closed) this.openSignaling()
    } catch (error) {
      this.fail(error)
    }
  }

  private openSignaling(): void {
    this.signaling = new WebSocketTransport(
      this.url,
      (raw) => void this.receive(raw),
      () => {
        if (this.closed) return
        this.fallbackTimer = setTimeout(() => {
          this.fallbackTimer = null
          this.activateRelay()
        }, this.options.p2pTimeoutMs ?? P2P_TIMEOUT_MS)
        void this.startPeer()
      },
      (terminal) => {
        if (this.closed) return
        if (terminal) {
          this.fail(new RemoteTransportError('controller session revoked', true))
          return
        }
        // 信令断开不能拖着已建立的 P2P;若是 relay 则走 bridge 原有重连。
        if (this.p2p?.readyState !== 1) this.closeTransport(false)
      },
      this.options.WebSocketImpl,
    )
  }

  private async startPeer(): Promise<void> {
    if (this.closed) return
    try {
      const Peer = this.options.PeerConnectionImpl ?? RTCPeerConnection
      if (!Peer) {
        this.activateRelay()
        return
      }
      const peer = new Peer({ iceServers: this.iceServers })
      this.peer = peer
      peer.addEventListener('icecandidate', (event) => {
        if (event.candidate)
          void this.signal({ type: 'candidate', candidate: event.candidate.toJSON() }).catch(
            (error) => this.fail(error),
          )
      })
      const channel = peer.createDataChannel(DC_LABEL, { ordered: true })
      const transport = new WebRtcDataChannelTransport(channel, (raw) => {
        void this.receive(raw)
      })
      this.p2p = transport
      transport.addEventListener('open', () => {
        if (this.closed) return
        this.activate(transport, 'p2p')
        // stats 在 DTLS 建立后才有 selected candidate pair。
        setTimeout(() => void this.refreshMode(), 500)
      })
      transport.addEventListener('close', () => {
        if (this.closed || this.active !== transport) return
        // 必须先清除已关闭的 P2P,否则 activateRelay 的 active 守卫会永久挡住回退。
        this.active = null
        this.readyState = 0
        if (this.signaling?.readyState === 1) this.activateRelay()
        else this.closeTransport(false)
      })
      const offer = await peer.createOffer()
      await peer.setLocalDescription(offer)
      await this.signal({ type: 'offer', sdp: peer.localDescription?.sdp ?? offer.sdp })
    } catch {
      this.activateRelay()
    }
  }

  private get iceServers(): RTCIceServer[] {
    return this.session.claim.iceServers
  }

  private encrypted(payload: () => Promise<unknown>): Promise<void> {
    const task = this.encryptionQueue.then(payload).then(() => undefined)
    this.encryptionQueue = task.catch(() => undefined)
    return task
  }

  private signal(payload: unknown): Promise<void> {
    return this.encrypted(async () => {
      if (this.closed || !this.signaling || this.signaling.readyState !== 1) return
      this.signaling.send(await this.secure.encodeSignal(payload))
    })
  }

  private receiveQueue: Promise<void> = Promise.resolve()

  private receive(raw: string): Promise<void> {
    const task = this.receiveQueue.then(() => this.receiveFrame(raw))
    this.receiveQueue = task.catch(() => undefined)
    return task
  }

  private async receiveFrame(raw: string): Promise<void> {
    try {
      const inner = await this.secure.decode(raw)
      if (this.closed) return
      if (inner.kind === 'signal') {
        await this.handleSignal(inner.payload)
        return
      }
      if (this.active) this.activeMessage(inner.payload)
    } catch (error) {
      this.fail(error)
    }
  }

  private async handleSignal(payload: unknown): Promise<void> {
    let message: { type?: string; sdp?: string; candidate?: RTCIceCandidateInit; reason?: string }
    try {
      message = typeof payload === 'string' ? JSON.parse(payload) : (payload as typeof message)
    } catch {
      throw new RemoteTransportError('invalid signal', true)
    }
    if (message?.reason || message?.type === 'revoked' || message?.type === 'controller.revoked') {
      throw new RemoteTransportError('controller session revoked', true)
    }
    if (!this.peer) return
    if (message.type === 'answer') {
      await this.peer.setRemoteDescription({ type: 'answer', sdp: message.sdp ?? '' })
      for (const candidate of this.pendingIce.splice(0)) await this.peer.addIceCandidate(candidate)
    } else if (message.type === 'candidate' && message.candidate) {
      if (this.peer.remoteDescription) await this.peer.addIceCandidate(message.candidate)
      else this.pendingIce.push(message.candidate)
    }
  }

  close(): void {
    this.closeTransport(false)
  }

  private activateRelay(): void {
    if (this.closed || this.active) return
    if (this.session.claim.allowRelay === false) {
      this.fail(new RemoteTransportError(RELAY_DISABLED_ERROR, true))
      return
    }
    if (this.signaling?.readyState !== 1) {
      this.closeTransport(false)
      return
    }
    this.closePeer()
    // WSS 握手已建立,视为 relay open;后续 rpc 都走同一加密 socket。
    this.signaling.readyState = 1
    this.activate(this.signaling, 'relay')
  }

  private activate(transport: SocketLikeTransport, mode: RemoteConnectionMode): void {
    if (this.closed || this.active) return
    if (this.fallbackTimer !== null) clearTimeout(this.fallbackTimer)
    this.fallbackTimer = null
    this.active = transport
    this.mode = mode
    this.readyState = 1
    this.dispatchMode()
    this.onopen?.({})
    const queued = this.queue.splice(0)
    for (const frame of queued) transport.send(frame)
  }

  private dispatchMode(): void {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('ea:remote-transport', {
          detail: {
            deviceId: this.secure.deviceId,
            epoch: this.secure.epoch,
            mode: this.mode,
            error: this.error,
          },
        }),
      )
    }
  }

  private activeMessage(payload: string): void {
    this.onmessage?.({ data: payload })
  }

  send(data: string): void {
    if (this.closed) throw new Error(this.error || 'remote transport is closed')
    if (!this.active) {
      this.queue.push(data)
      return
    }
    void this.sendEncrypted(data)
  }

  private async sendEncrypted(data: string): Promise<void> {
    try {
      await this.encrypted(async () => {
        const frame = await this.secure.encode({ kind: 'rpc', payload: data })
        if (!this.closed && this.active) this.active.send(frame)
      })
    } catch (error) {
      this.fail(error)
    }
  }

  private closePeer(): void {
    this.pendingIce = []
    this.p2p?.close()
    this.peer?.close()
    this.p2p = null
    this.peer = null
  }

  private closeTransport(terminal: boolean, error: string | null = null): void {
    if (this.closed) return
    this.closed = true
    this.readyState = 3
    this.error = error
    if (terminal) markRemoteSessionTerminal(this.secure.deviceId, this.secure.epoch)
    if (this.fallbackTimer !== null) clearTimeout(this.fallbackTimer)
    this.closePeer()
    this.signaling?.close()
    this.signaling = null
    this.active = null
    this.mode = 'offline'
    this.dispatchMode()
    const event = { error: this.error ?? undefined }
    this.onclose?.(event)
    if (error) this.onerror?.(event)
  }

  private fail(error: unknown): void {
    this.closeTransport(
      error instanceof RemoteTransportError && error.terminal,
      error instanceof Error ? error.message : null,
    )
  }

  async refreshMode(): Promise<void> {
    interface StatsReport {
      type: string
      state?: string
      localCandidateId?: string
      remoteCandidateId?: string
      candidateType?: string
    }
    const peer = this.peer as
      | (RTCPeerConnection & { getConnectionStats?: () => Promise<Map<string, StatsReport>> })
      | null
    if (!peer || this.active !== this.p2p || !peer.getConnectionStats) return
    try {
      const stats = await peer.getConnectionStats()
      let relayed = false
      stats.forEach((report) => {
        if (report.type !== 'candidate-pair' || report.state !== 'succeeded') return
        const local = report.localCandidateId ? stats.get(report.localCandidateId) : undefined
        const remote = report.remoteCandidateId ? stats.get(report.remoteCandidateId) : undefined
        if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') relayed = true
      })
      this.mode = relayed ? 'turn' : 'p2p'
      this.dispatchMode()
    } catch {
      /* stats 失败不改变已建立的数据通道 */
    }
  }
}

export function createRemoteTransport(
  session: RemoteBrowserSession,
  options: TransportOptions = {},
): RemoteTransport {
  const secure = new RemoteSecureChannel(session.claim.deviceId, session.claim.epoch)
  return new RemoteControlTransport(remoteSocketUrl(), secure, session, options)
}

/** P2P 打开后异步识别 TURN;设置页与连接中心可调用。 */
export async function refreshRemoteTransportMode(transport: RemoteTransport): Promise<void> {
  if (transport instanceof RemoteControlTransport) await transport.refreshMode()
}

export function remoteSocketUrl(): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${window.location.host}${remoteBasePath('/ws')}`
}

export function defaultRelayUrl(): string {
  return REMOTE_DEFAULT_RELAY
}
