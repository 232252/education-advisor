// =============================================================
// adapters/qq/gateway — QQ Bot WebSocket Gateway 薄客户端
// RESUME + 指数退避重连 + session_id/last_seq 保持
// =============================================================

import { EventEmitter } from 'node:events'
import WebSocket from 'ws'
import { detachAndCloseWs } from '../_shared/ws-teardown'
import {
  QQ_DEFAULT_API_BASE,
  QQ_INTENT_DIRECT_MESSAGE,
  QQ_INTENT_GROUP_AND_C2C,
  QQ_INTENT_PUBLIC_GUILD_MESSAGES,
  QQ_OP_DISPATCH,
  QQ_OP_HEARTBEAT,
  QQ_OP_HEARTBEAT_ACK,
  QQ_OP_HELLO,
  QQ_OP_IDENTIFY,
  QQ_OP_INVALID_SESSION,
  QQ_OP_RECONNECT,
  QQ_OP_RESUME,
  QQ_RECONNECT_DELAYS_MS,
} from './constants'
import { type FetchLike, fetchQqAccessToken, fetchQqGatewayUrl } from './token'

/** WebSocket 最小接口(与钉钉 WsLike 同构;测试可注入假实现) */
export interface WsLike {
  on(event: 'open', fn: () => void): this
  on(event: 'close', fn: (code: number, reason: Buffer) => void): this
  on(event: 'error', fn: (err: Error) => void): this
  on(event: 'message', fn: (data: Buffer | string) => void): this
  off?(event: string, fn: (...args: never[]) => void): this
  removeAllListeners?(event?: string): this
  send(data: string): void
  close(code?: number, reason?: string): void
  readyState: number
}

export type WsFactory = (url: string) => WsLike

const WS_OPEN = 1

export interface QqGatewayOptions {
  appId: string
  clientSecret: string
  apiBase?: string
  fetchImpl?: FetchLike
  wsFactory?: WsFactory
  onDispatch: (eventType: string, data: unknown) => void
}

export class QqGatewayClient extends EventEmitter {
  private ws: WsLike | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private lastSeq: number | null = null
  private sessionId: string | null = null
  private stopped = false
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private accessToken = ''
  /** batch85: 连续未收到心跳 ACK 的拍数(半开连接看门狗) */
  private missedAcks = 0

  constructor(private readonly opts: QqGatewayOptions) {
    super()
  }

  getReconnectAttempt(): number {
    return this.reconnectAttempt
  }

  async connect(): Promise<void> {
    this.stopped = false
    this.emit('status', 'connecting')
    const fetchImpl = this.opts.fetchImpl ?? fetch
    const tokenCache = await fetchQqAccessToken(this.opts.appId, this.opts.clientSecret, fetchImpl)
    this.accessToken = tokenCache.accessToken
    const url = await fetchQqGatewayUrl(
      tokenCache.accessToken,
      this.opts.apiBase || QQ_DEFAULT_API_BASE,
      fetchImpl,
    )
    // 防呆: 两次 await fetch 期间 stop() 可能已置 stopped=true 并清 ws,
    // fetch 完成后复查 — 已停止则不再建 WS(否则僵尸客户端 + HELLO 后心跳永久泄漏)。
    if (this.stopped) return
    const factory = this.opts.wsFactory ?? ((u: string) => new WebSocket(u) as unknown as WsLike)
    const ws = factory(url)
    this.ws = ws

    try {
      await new Promise<void>((resolve, reject) => {
        const onOpen = () => {
          cleanup()
          resolve()
        }
        const onError = (err: Error) => {
          cleanup()
          reject(err)
        }
        const cleanup = () => {
          if (typeof ws.off === 'function') {
            ws.off('open', onOpen as (...args: never[]) => void)
            ws.off('error', onError as (...args: never[]) => void)
          } else {
            ws.removeAllListeners?.('open')
            ws.removeAllListeners?.('error')
          }
        }
        ws.on('open', onOpen)
        ws.on('error', onError)
      })
    } catch (err) {
      // batch197: 握手失败须收尾 — 原实现摘掉 error 监听后直接抛出,this.ws
      // 指着一条无监听、未关闭的死连接,迟到错误成未捕获异常。
      if (this.ws === ws) this.ws = null
      detachAndCloseWs(ws, 1000, 'handshake-failed')
      throw err
    }

    ws.on('message', (raw) => this.onMessage(raw))
    ws.on('close', () => {
      this.clearHeartbeat()
      if (!this.stopped) {
        this.emit('status', 'connecting')
        this.scheduleReconnect()
      }
    })
    ws.on('error', (err) => {
      this.emit('status', 'error', err.message)
    })
  }

  private onMessage(raw: Buffer | string): void {
    let payload: { op?: number; s?: number | null; t?: string; d?: unknown }
    try {
      payload = JSON.parse(String(raw))
    } catch {
      return
    }
    if (typeof payload.s === 'number') this.lastSeq = payload.s
    const op = payload.op
    // batch85: 心跳 ACK — 连接 alive 证据,清零看门狗计数
    if (op === QQ_OP_HEARTBEAT_ACK) {
      this.missedAcks = 0
      return
    }
    if (op === QQ_OP_HELLO) {
      const d = (payload.d as { heartbeat_interval?: number }) || {}
      // 防呆: heartbeat_interval 脏值(0/负数/非数字)经 Number 变 0/NaN,
      // setInterval 按 ~1ms 触发 → 心跳帧洪泛自 DoS(官方封禁)。回落默认。
      const rawInterval = Number(d.heartbeat_interval ?? 41250)
      const interval = Number.isFinite(rawInterval) && rawInterval > 0 ? rawInterval : 41250
      this.startHeartbeat(interval)
      if (this.sessionId && this.lastSeq != null) {
        this.sendResume()
      } else {
        this.sendIdentify()
      }
      return
    }
    if (op === QQ_OP_DISPATCH) {
      const t = String(payload.t ?? '')
      if (t === 'READY') {
        const d = (payload.d as { session_id?: string }) || {}
        if (d.session_id) this.sessionId = String(d.session_id)
        this.reconnectAttempt = 0
        this.emit('status', 'connected')
      } else if (t === 'RESUMED') {
        this.reconnectAttempt = 0
        this.emit('status', 'connected')
      }
      if (t) this.opts.onDispatch(t, payload.d)
      return
    }
    if (op === QQ_OP_RECONNECT) {
      this.ws?.close()
      return
    }
    if (op === QQ_OP_INVALID_SESSION) {
      const canResume = Boolean(payload.d)
      if (!canResume) {
        this.sessionId = null
        this.lastSeq = null
      }
      this.ws?.close()
    }
  }

  private sendIdentify(): void {
    const intents =
      QQ_INTENT_GROUP_AND_C2C | QQ_INTENT_PUBLIC_GUILD_MESSAGES | QQ_INTENT_DIRECT_MESSAGE
    this.send({
      op: QQ_OP_IDENTIFY,
      d: {
        token: `QQBot ${this.accessToken}`,
        intents,
        shard: [0, 1],
      },
    })
  }

  private sendResume(): void {
    this.send({
      op: QQ_OP_RESUME,
      d: {
        token: `QQBot ${this.accessToken}`,
        session_id: this.sessionId,
        seq: this.lastSeq,
      },
    })
  }

  private startHeartbeat(intervalMs: number): void {
    this.clearHeartbeat()
    this.missedAcks = 0
    this.heartbeatTimer = setInterval(() => {
      // batch85: ACK 看门狗 — TCP 半开时无 close 事件,只发心跳永不重连,
      // 消息静默丢失。连续 2 拍未收 op11 ACK 判定半开,主动 close 走
      // 既有退避重连(RESUME 保会话)。收到 ACK 即清零(见 onMessage)。
      if (this.missedAcks >= 2) {
        this.missedAcks = 0
        try {
          this.ws?.close()
        } catch {
          /* ignore */
        }
        return
      }
      this.missedAcks++
      this.send({ op: QQ_OP_HEARTBEAT, d: this.lastSeq })
    }, intervalMs)
  }

  private clearHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private send(obj: unknown): void {
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.ws.send(JSON.stringify(obj))
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return
    if (this.reconnectTimer) return
    const delay =
      QQ_RECONNECT_DELAYS_MS[Math.min(this.reconnectAttempt, QQ_RECONNECT_DELAYS_MS.length - 1)] ??
      30_000
    this.reconnectAttempt++
    this.emit('reconnect', this.reconnectAttempt, delay)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.stopped) return
      void this.connect().catch((err) => {
        this.emit('status', 'error', err instanceof Error ? err.message : String(err))
        this.scheduleReconnect()
      })
    }, delay)
  }

  stop(): void {
    this.stopped = true
    this.clearHeartbeat()
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
    this.ws = null
  }

  forceReconnect(reason?: string): void {
    void reason
    try {
      this.ws?.close()
    } catch {
      /* ignore */
    }
  }
}
