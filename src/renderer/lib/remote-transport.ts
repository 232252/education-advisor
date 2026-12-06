// =============================================================
// 远程控制通道: /app/<deviceId>/ 专用,端到端 P-256 ECDH + AES-GCM。
// 扫码直连:信令一建立就先用同一 WSS 中继(立即可用),P2P 在后台尝试,
// DataChannel 打通后经有序握手无感切过去。中继不可用时退回「P2P 优先、9 秒超时」。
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
/** 上行序号按 (deviceId, epoch) 记在标签页里,同一条会话里断线重连要接着数。 */
const UPLINK_SEQ_KEY = 'ea-remote-uplink-seq'
/** P2P 优先路径(中继不可用)下等 DataChannel 的时间。 */
const P2P_TIMEOUT_MS = 9000
/** 切换握手的时限:超时就留在中继上,关掉 P2P。 */
const HANDOVER_TIMEOUT_MS = 3000
/** 中继优先时 P2P 迟迟打不通,到点关掉 PeerConnection 释放资源。 */
const PEER_IDLE_CLOSE_MS = 30_000
const DC_LABEL = 'ea-remote-v1'

/**
 * 中继优先时是否在后台尝试 P2P 并无感切换。出问题时改成 false 即退回
 * 「P2P 优先、9 秒超时回退」的旧行为,不需要动协议。
 */
export const REMOTE_P2P_UPGRADE = true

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

/**
 * 中继关闭手机控制通道时给出的原因(与中继 http.go 的 close* 状态码一一对应)。
 * replaced / owner / key-revoked 不自动重连——恢复页先给人看一句话,等人点「重新连接」;
 * device-offline / session-ended 由恢复页自动重新建立会话。
 */
export type RemoteCloseReason =
  | 'replaced'
  | 'owner'
  | 'key-revoked'
  | 'device-offline'
  | 'session-ended'

/** 把 WebSocket 关闭码翻成中继给出的原因;不是中继的明确关闭(断网、正常关闭、旧中继的 1008)返回 null。 */
export function classifyRemoteClose(code: number): RemoteCloseReason | null {
  switch (code) {
    case 4001:
      return 'replaced'
    case 4002:
      return 'owner'
    case 4003:
      return 'key-revoked'
    case 4004:
      return 'device-offline'
    case 4005:
      return 'session-ended'
    default:
      return null
  }
}

/**
 * 整页跳到中继的恢复页。跳转实现做成参数:jsdom 的 location 不可改写,测试注入替身。
 * @param navigate 可注入的跳转实现(测试用,默认 window.location.assign)
 */
export function navigateToRemoteResume(
  url: string,
  navigate: (url: string) => void = (target) => window.location.assign(target),
): void {
  navigate(url)
}

/** 中继的 controller.revoked 通知里的 reason 字段。 */
function relayNoticeReason(reason: unknown): RemoteCloseReason | null {
  switch (reason) {
    case 'replaced':
    case 'owner':
    case 'key-revoked':
    case 'device-offline':
      return reason
    case 'expired':
      return 'session-ended'
    default:
      return null
  }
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
    sessionStorage.removeItem(UPLINK_SEQ_KEY)
  } catch {
    /* ignore */
  }
}

/** 这条会话到目前为止发出过的最大上行序号;没发过、或换了会话就是 0。 */
function readUplinkSequence(deviceId: string, epoch: number): number {
  const saved = readJson<{ deviceId?: unknown; epoch?: unknown; seq?: unknown }>(UPLINK_SEQ_KEY)
  if (!saved || saved.deviceId !== deviceId || saved.epoch !== epoch) return 0
  return typeof saved.seq === 'number' && Number.isSafeInteger(saved.seq) && saved.seq > 0
    ? saved.seq
    : 0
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
    // 会话密钥的派生材料:一次性二维码用配对码;凭访问钥匙的会话用钥匙的主机公钥
    // (钥匙的码不回给手机——长期有效的秘密只在扫码那一刻出现一次)。与 Agent 的 activate 一致。
    const binding = claim.viaKey === true ? claim.hostEphemeralPublicKey : claim.pairingCode
    const salt = await subtle.digest(
      'SHA-256',
      concat(
        encoder.encode('ea-remote-v1\0'),
        encoder.encode(claim.deviceId),
        encoder.encode('\0'),
        encoder.encode(String(claim.epoch)),
        encoder.encode('\0'),
        encoder.encode(binding),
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

  /**
   * 上行序号从 start 接着数。对端按 epoch 严格递增地防重放:同一条会话里断线重连
   * (网络切换、中继掐断)之后新建的通道如果从 1 重来,之后的帧会全部被当成重放丢掉。
   */
  resumeSendSequence(start: number): void {
    if (Number.isSafeInteger(start) && start > this.sendSeq) this.sendSeq = start
  }

  async encode(inner: RemoteInnerMessage): Promise<string> {
    if (!this.key) throw new Error('secure channel is not ready')
    if (this.sendSeq >= Number.MAX_SAFE_INTEGER)
      throw new RemoteTransportError('sequence exhausted', true)
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const seq = ++this.sendSeq
    // 占用序号时就落盘:存下来的值只会不小于真正发出去过的最大序号。
    if (this.direction === 'c2d')
      storageSet(
        UPLINK_SEQ_KEY,
        JSON.stringify({ deviceId: this.deviceId, epoch: this.epoch, seq }),
      )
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
  /** 中继明确关闭连接时给出的原因(见 classifyRemoteClose);断网、正常关闭为 null。 */
  readonly closeReason: RemoteCloseReason | null
}

interface TransportOptions {
  WebSocketImpl?: typeof WebSocket
  PeerConnectionImpl?: typeof RTCPeerConnection
  p2pTimeoutMs?: number
  /** 中继优先 + P2P 无感切换;默认 REMOTE_P2P_UPGRADE。 */
  p2pUpgrade?: boolean
  handoverTimeoutMs?: number
}

type Event = { data?: string; error?: string }

/** 切换握手期间暂存的上行帧:没有落到任何通道上,所以还没有序号。 */
type HeldFrame = { kind: 'rpc'; data: string } | { kind: 'signal'; payload: unknown }

export const RELAY_DISABLED_ERROR =
  '桌面端已关闭中继回退，无法建立远程控制通道。请先在桌面端开启「允许经 WSS 中继连接」或恢复 P2P/TURN 连接。'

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
    onClose: (terminal: boolean, reason: RemoteCloseReason | null) => void,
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
      // 中继的明确关闭(4001–4005)一律终止这条会话:恢复由中继的恢复页重新建立会话;
      // 1008 是旧中继的笼统拒绝,照旧当「已被撤销」。
      const reason = classifyRemoteClose(event.code)
      onClose(reason !== null || event.code === 1008, reason)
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
  closeReason: RemoteCloseReason | null = null
  private active: SocketLikeTransport | null = null
  private signaling: WebSocketTransport | null = null
  private peer: RTCPeerConnection | null = null
  private pendingIce: RTCIceCandidateInit[] = []
  private p2p: WebRtcDataChannelTransport | null = null
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  /** 建立前(没有任何通道)排队的请求明文。 */
  private queue: string[] = []
  private secure: RemoteSecureChannel
  private encryptionQueue: Promise<unknown> = Promise.resolve()
  /** 中继已经先用上:DataChannel 打通后要握手再切,而不是直接接管。 */
  private relayFirst = false
  private handover: 'idle' | 'offered' | 'done' | 'failed' = 'idle'
  /** offer 发出后为 true:握手完成前上行帧不落到任何通道上。 */
  private holdOutbound = false
  private held: HeldFrame[] = []
  private handoverTimer: ReturnType<typeof setTimeout> | null = null
  private peerTimer: ReturnType<typeof setTimeout> | null = null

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
      // 同一条会话里重建通道(网络切换、中继掐断后桥重连):上行序号接着上次的地方数。
      this.secure.resumeSendSequence(
        readUplinkSequence(this.session.claim.deviceId, this.session.claim.epoch),
      )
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
        const canTryP2P = Boolean(this.options.PeerConnectionImpl ?? RTCPeerConnection)
        this.relayFirst =
          (this.options.p2pUpgrade ?? REMOTE_P2P_UPGRADE) &&
          this.session.claim.allowRelay !== false &&
          canTryP2P
        if (this.relayFirst) {
          // 扫码直连:中继立即可用,P2P 在后台尝试,打通后无感切换。
          this.activateRelay(true)
          void this.startPeer()
          return
        }
        // 中继不可用(或升级被关掉):P2P 优先,超时再回退。
        this.fallbackTimer = setTimeout(() => {
          this.fallbackTimer = null
          this.activateRelay()
        }, this.options.p2pTimeoutMs ?? P2P_TIMEOUT_MS)
        void this.startPeer()
      },
      (terminal, reason) => {
        if (this.closed) return
        if (terminal) {
          // 中继明确关闭:记下原因。桥据此跳到中继的恢复页——自动重新建立会话,
          // 或者(被替换 / 被电脑端断开 / 钥匙作废)先给人看一句话。
          this.closeReason = reason
          this.fail(
            new RemoteTransportError(
              reason ? `controller session ended: ${reason}` : 'controller session revoked',
              true,
            ),
          )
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
      if (this.relayFirst) this.armPeerGuard()
      peer.addEventListener('connectionstatechange', () => {
        // P2P 还没接管就失败了(对称 NAT、UDP 被封):放弃这次升级,释放 PeerConnection。
        if (
          !this.closed &&
          this.active !== transport &&
          (peer.connectionState === 'failed' || peer.connectionState === 'closed')
        )
          this.abortHandover()
      })
      transport.addEventListener('open', () => {
        if (this.closed) return
        // DataChannel 打开不等于可以接管:两端先握手,见 beginHandover。
        void this.beginHandover()
      })
      transport.addEventListener('close', () => {
        if (this.closed) return
        if (this.active !== transport) {
          // 还没接管就断了:放弃这次升级(已经在中继上,或按「P2P 建不起来」回退)。
          this.abortHandover()
          return
        }
        // 必须先清除已关闭的 P2P,否则 activateRelay 的 active 守卫会永久挡住回退。
        this.active = null
        this.readyState = 0
        this.handover = 'failed'
        if (this.signaling?.readyState === 1) this.returnToRelay()
        else this.closeTransport(false)
      })
      const offer = await peer.createOffer()
      await peer.setLocalDescription(offer)
      await this.signal({ type: 'offer', sdp: peer.localDescription?.sdp ?? offer.sdp })
    } catch {
      this.closePeer()
      this.activateRelay()
    }
  }

  /**
   * 切换握手(中继 → P2P)。WSS(over TCP)与 ordered DataChannel 都是有序流,
   * 所以用分界帧就能保证不乱序——接收端对序号严格单调,跨通道乱序的帧会被当重放丢弃:
   *
   *   offer  经 WSS 发出,是 WSS 上最后一条上行;之后的上行先暂存
   *   ready  Agent 经 WSS 回复,是 WSS 上最后一条下行;此后下行只到 DataChannel
   *   go     经 DataChannel 发出;此后上行只走 DataChannel,暂存帧依序补发
   *
   * 中继不可用的 P2P 优先路径走同一套握手,只是此刻还没有激活的通道。
   */
  private async beginHandover(): Promise<void> {
    if (this.handover !== 'idle' || !this.signaling || this.signaling.readyState !== 1) {
      // 信令已断,握手无从谈起:放弃这次升级。
      this.abortHandover()
      return
    }
    this.handover = 'offered'
    this.handoverTimer = setTimeout(
      () => this.abortHandover(),
      this.options.handoverTimeoutMs ?? HANDOVER_TIMEOUT_MS,
    )
    try {
      await this.encrypted(async () => {
        if (this.closed || this.handover !== 'offered') return
        if (this.signaling?.readyState !== 1) return
        // offer 是 WSS 上最后一条上行帧:此后上行先暂存,等切换完成再依序补发。
        this.holdOutbound = true
        this.signaling.send(await this.secure.encodeSignal({ type: 'handover', step: 'offer' }))
      })
    } catch (error) {
      this.fail(error)
    }
  }

  /** 收到 ready:下行已经只到 DataChannel,上行切过去也不会乱序。 */
  private adoptDataChannel(dc: WebRtcDataChannelTransport): void {
    const switching = this.active !== null
    void this.encrypted(async () => {
      if (this.closed) return
      // 排队期间状态变了(通道断开、已关闭):不再切换,让关闭路径去收尾。
      if (switching ? this.active !== this.signaling : this.active !== null) return
      // go 是 DataChannel 上的第一条上行帧。
      dc.send(await this.secure.encodeSignal({ type: 'handover', step: 'go' }))
      this.active = dc
      for (const item of this.held.splice(0)) {
        if (this.closed) return
        dc.send(
          item.kind === 'signal'
            ? await this.secure.encodeSignal(item.payload)
            : await this.secure.encode({ kind: 'rpc', payload: item.data }),
        )
      }
      this.holdOutbound = false
    }).then(
      () => {
        if (this.closed || this.active !== dc) return
        this.mode = 'p2p'
        this.readyState = 1
        this.dispatchMode()
        if (!switching) {
          // P2P 优先路径:此刻才对上层表现为「已连接」,并把建立前排队的请求补发。
          this.onopen?.({})
          for (const data of this.queue.splice(0)) void this.sendEncrypted(data)
        }
        // stats 在 DTLS 建立后才有 selected candidate pair。
        setTimeout(() => void this.refreshMode(), 500)
      },
      (error) => this.fail(error),
    )
  }

  /** 放弃这次升级:留在中继上(或按 P2P 失败回退),把握手期间暂存的上行帧依序补发。 */
  private abortHandover(): void {
    if (this.handover === 'done' || this.handover === 'failed') return
    this.handover = 'failed'
    this.clearHandoverTimer()
    this.closePeer()
    if (this.closed) return
    const held = this.held.splice(0)
    this.holdOutbound = false
    for (const item of held) {
      // ICE 候选这时已无意义
      if (item.kind === 'rpc') void this.sendEncrypted(item.data)
    }
    if (!this.active) this.activateRelay()
  }

  /** 已在 P2P 上运行时 DataChannel 断开:通知 Agent 后退回中继,与今天的行为一致。 */
  private returnToRelay(): void {
    void this.encrypted(async () => {
      if (this.closed || !this.signaling || this.signaling.readyState !== 1) return
      this.signaling.send(await this.secure.encodeSignal({ type: 'handover', step: 'fallback' }))
    }).then(
      () => {
        if (!this.closed) this.activateRelay()
      },
      (error) => this.fail(error),
    )
  }

  /** 中继优先时 P2P 迟迟打不通:到点关掉 PeerConnection 释放资源,不影响中继上的连接。 */
  private armPeerGuard(): void {
    this.peerTimer = setTimeout(() => {
      this.peerTimer = null
      if (!this.closed && this.active !== this.p2p && this.handover !== 'offered') this.closePeer()
    }, PEER_IDLE_CLOSE_MS)
  }

  private clearHandoverTimer(): void {
    if (this.handoverTimer !== null) clearTimeout(this.handoverTimer)
    this.handoverTimer = null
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
      if (this.closed) return
      // 握手期间(offer 之后)上行不能落到 WSS 上,否则与之后的 DataChannel 帧可能乱序。
      if (this.holdOutbound) {
        this.held.push({ kind: 'signal', payload })
        return
      }
      if (this.signaling?.readyState !== 1) return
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
      // 中继自己发的明文通知(不是加密帧):连接马上会被它关掉,先按通知里的原因收尾。
      if (raw.length < 512 && raw.includes('"controller.revoked"')) {
        let reason: RemoteCloseReason | null = null
        try {
          reason = relayNoticeReason((JSON.parse(raw) as { reason?: unknown }).reason)
        } catch {
          /* 不是 JSON:当作没有原因 */
        }
        if (reason) {
          this.closeReason = reason
          this.fail(new RemoteTransportError(`controller session ended: ${reason}`, true))
          return
        }
      }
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
    let message: {
      type?: string
      sdp?: string
      candidate?: RTCIceCandidateInit
      reason?: string
      step?: string
      ok?: boolean
    }
    try {
      message = typeof payload === 'string' ? JSON.parse(payload) : (payload as typeof message)
    } catch {
      throw new RemoteTransportError('invalid signal', true)
    }
    if (message?.reason || message?.type === 'revoked' || message?.type === 'controller.revoked') {
      throw new RemoteTransportError('controller session revoked', true)
    }
    if (message.type === 'handover') {
      if (message.step === 'ready' && this.handover === 'offered') {
        this.clearHandoverTimer()
        const channel = this.p2p
        if (message.ok && channel && channel.readyState === 1) this.adoptDataChannel(channel)
        else this.abortHandover()
      }
      return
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

  /** keepPeer:中继优先时先启用中继,但保留后台的 P2P 尝试,等握手再切。 */
  private activateRelay(keepPeer = false): void {
    if (this.closed || this.active) return
    if (this.session.claim.allowRelay === false) {
      this.fail(new RemoteTransportError(RELAY_DISABLED_ERROR, true))
      return
    }
    if (this.signaling?.readyState !== 1) {
      this.closeTransport(false)
      return
    }
    if (!keepPeer) this.closePeer()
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
    // 建立前排队的请求也要经加密通道发出,与 open 之后的请求走同一条路径——
    // 直接把明文写进通道会被对端当成非法帧丢弃。
    for (const data of this.queue.splice(0)) void this.sendEncrypted(data)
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
        if (this.closed) return
        // 握手期间(offer 之后)上行不落到任何通道上,保序暂存;序号要等真正发出时才占用。
        if (this.holdOutbound) {
          this.held.push({ kind: 'rpc', data })
          return
        }
        const frame = await this.secure.encode({ kind: 'rpc', payload: data })
        if (!this.closed && this.active) this.active.send(frame)
      })
    } catch (error) {
      this.fail(error)
    }
  }

  private closePeer(): void {
    if (this.peerTimer !== null) clearTimeout(this.peerTimer)
    this.peerTimer = null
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
    this.clearHandoverTimer()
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
